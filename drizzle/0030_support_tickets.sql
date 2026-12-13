CREATE TABLE public.support_tickets (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public."user"(id),
 category varchar(16) NOT NULL CHECK(category IN ('error','refund','other')),
 status varchar(16) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','completed')),
 subject varchar(120) NOT NULL, order_id uuid REFERENCES public.payment_orders(id),
 task_id uuid REFERENCES public.commercial_tasks(id), refund_id uuid UNIQUE REFERENCES public.commercial_refunds(id),
 snapshot jsonb NOT NULL DEFAULT '{}', customer_read_at timestamptz NOT NULL DEFAULT now(),
 admin_read_at timestamptz NOT NULL DEFAULT '1970-01-01', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX support_refund_order_unique ON public.support_tickets(order_id) WHERE category='refund' AND order_id IS NOT NULL;
CREATE INDEX support_ticket_user_idx ON public.support_tickets(user_id,updated_at);
CREATE INDEX support_ticket_queue_idx ON public.support_tickets(status,updated_at);
CREATE TABLE public.support_messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ticket_id uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
 author_id uuid REFERENCES public."user"(id), author_role varchar(12) NOT NULL CHECK(author_role IN ('customer','admin','system')),
 body text NOT NULL CHECK(length(body) BETWEEN 1 AND 5000), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_message_ticket_idx ON public.support_messages(ticket_id,created_at);
CREATE TABLE public.support_attachments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public."user"(id),
 message_id uuid REFERENCES public.support_messages(id) ON DELETE CASCADE, storage_key text NOT NULL UNIQUE,
 mime varchar(24) NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp')),
 size integer NOT NULL CHECK(size BETWEEN 1 AND 3145728), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_attachment_owner_idx ON public.support_attachments(user_id);
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_tickets, public.support_messages, public.support_attachments FROM PUBLIC, anon, authenticated;

INSERT INTO public.support_tickets(id,user_id,category,status,subject,order_id,refund_id,snapshot,created_at,updated_at)
SELECT r.id,r.user_id,'refund',CASE WHEN r.state='requested' THEN 'pending' WHEN r.state IN ('processing','review') THEN 'processing' ELSE 'completed' END,
 left(r.reason,120),r.order_id,r.id,jsonb_build_object('legacyRefund',true),r.created_at,r.updated_at
FROM public.commercial_refunds r ON CONFLICT DO NOTHING;
INSERT INTO public.support_messages(ticket_id,author_id,author_role,body,created_at)
SELECT t.id,r.user_id,'customer',r.reason,r.created_at FROM public.support_tickets t
JOIN public.commercial_refunds r ON r.id=t.refund_id
WHERE NOT EXISTS(SELECT 1 FROM public.support_messages m WHERE m.ticket_id=t.id);

-- Existing refund APIs and merchant reconciliation remain the sole money-moving paths.
CREATE FUNCTION public.sync_refund_support_ticket() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE target_id uuid;
BEGIN
 IF TG_OP='UPDATE' AND NEW.state IS NOT DISTINCT FROM OLD.state AND NEW.reason IS NOT DISTINCT FROM OLD.reason THEN RETURN NEW; END IF;
 INSERT INTO public.support_tickets(user_id,category,status,subject,order_id,refund_id,created_at,updated_at)
 VALUES(NEW.user_id,'refund',CASE WHEN NEW.state='requested' THEN 'pending' WHEN NEW.state IN ('processing','review') THEN 'processing' ELSE 'completed' END,
 left(NEW.reason,120),NEW.order_id,NEW.id,NEW.created_at,NEW.updated_at)
 ON CONFLICT(order_id) WHERE category='refund' AND order_id IS NOT NULL DO UPDATE
 SET refund_id=EXCLUDED.refund_id,status=EXCLUDED.status,updated_at=now()
 RETURNING id INTO target_id;
 IF TG_OP='INSERT' THEN
   INSERT INTO public.support_messages(ticket_id,author_id,author_role,body) VALUES(target_id,NEW.user_id,'customer',NEW.reason);
 ELSE
   INSERT INTO public.support_messages(ticket_id,author_role,body) VALUES(target_id,'system','refund:'||NEW.state);
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sync_refund_support_ticket() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER commercial_refund_support_sync AFTER INSERT OR UPDATE OF state,reason ON public.commercial_refunds
FOR EACH ROW EXECUTE FUNCTION public.sync_refund_support_ticket();
