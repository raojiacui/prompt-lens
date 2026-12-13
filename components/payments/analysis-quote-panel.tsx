"use client";
import { useEffect, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { X } from "lucide-react";
import { ASTRA_ANALYSIS_SCENE_CREDITS, type SceneInterval } from "@/lib/billing/pricing-v6";
import { listModels } from "@/lib/ai/model-registry";
import { isUserProvider, providerName, type UserProvider } from "@/lib/ai/providers";
import { SceneVideoPreview } from "@/components/workflow/scene-video-preview";
import { ShotDownloadButton } from "@/components/workflow/shot-download-button";
import { AnalysisTaskProgress } from "./analysis-task-progress";
import { AnalysisTaskDetails } from "./analysis-task-details";
import type { AnalysisDiagnostics } from "@/lib/billing/analysis-diagnostics";
import { fetchWithSessionRefresh } from "@/lib/auth/session-fetch";
import { taskFailureMessage, type TaskFailureContext } from "@/lib/billing/task-failure-message";

type AnalysisPreparation = { id: string; scenes: SceneInterval[]; durationUs: number };

class AnalysisRequestError extends Error {
  constructor(message: string, readonly code?: string, readonly retryable = false, readonly rejected = false) { super(message); }
}
type AnalysisQuoteSource = { projectId: string; mediaUrl: string; mediaName: string; outputLanguage: "zh" | "en"; automaticSplit: boolean; payer?: "platform" | "byok"; modelId?: string };

export function AnalysisQuotePanel({ source, onClose, onComplete, onPartial, onLockChange }: { source: AnalysisQuoteSource; onClose: () => void; onComplete: (bundle: unknown, notice?: string) => void; onPartial?: (bundle: unknown) => void; onLockChange?: (locked: boolean) => void }) {
  const zh = useLocale() === "zh";
  const automaticSplit = source.automaticSplit;
  const payer = source.payer ?? "platform";
  const selectedModelId = source.modelId || "analysis-deepseek-v4-1-flash";
  const astra = selectedModelId === "analysis-gpt-6.3-astra" || selectedModelId === "gpt-6.3-astra";
  const model = astra ? "astra" : "flash";
  const modelName = listModels("analysis").find(item => item.id === selectedModelId)?.displayName || selectedModelId;
  const [preparation, setPreparation] = useState<AnalysisPreparation | null>(null);
  const [downloading, setDownloading] = useState(false);
  const downloadController = useRef<AbortController | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [savedQuote, setQuote] = useState<{ id: string; credits: number; splitCredits: number; analysisCredits: number; provider?: UserProvider; expiresAt?: string; requestKey: string } | null>(null);
  const [taskId, setTaskId] = useState("");
  const [diagnostics, setDiagnostics] = useState<AnalysisDiagnostics>();
  const [lastSyncedAt, setLastSyncedAt] = useState<number>();
  const [connection, setConnection] = useState<"ok" | "error" | "auth">("ok");
  const [failure, setFailure] = useState<TaskFailureContext>({});
  const [state, setState] = useState("");
  const [taskProgress, setTaskProgress] = useState({ phase: "preparing", total: 0, finished: 0, startedAt: 0, checkpointAt: 0 });
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(true);
  const [needsPreparation, setNeedsPreparation] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [confirmationStarted, setConfirmationStarted] = useState(false);
  const preparationRequest = useRef<Promise<AnalysisPreparation> | null>(null);
  const automaticPreviewRetries = useRef(0);
  const selectionToRestore = useRef<SceneInterval[] | null>(null);
  const [error, setError] = useState("");
  const completed = useRef(false);
  const selectAll = useRef<HTMLInputElement>(null);
  const playingPreview = useRef<HTMLVideoElement | null>(null);
  const selectedScenes = preparation?.scenes.filter(scene => selected.includes(scene.id)) || [];
  const allSelected = Boolean(preparation && selectedScenes.length === preparation.scenes.length);
  const selectionLocked = busy || downloading || confirmationStarted;
  const selectedSeconds = selectedScenes.reduce((total, scene) => total + scene.endUs - scene.startUs, 0) / 1000000;
  const selectionKey = JSON.stringify(selected);
  const quoteRequestKey = JSON.stringify([preparation?.id, selectionKey, payer, selectedModelId, automaticSplit, source.outputLanguage]);
  const quote = savedQuote?.requestKey === quoteRequestKey ? savedQuote : null;
  const accountName = isUserProvider(quote?.provider) ? providerName(quote.provider, zh ? "zh" : "en") : (zh ? "对应供应商" : "provider");
  useEffect(() => { onLockChange?.(selectionLocked); }, [selectionLocked, onLockChange]);
  const onCompleteRef = useRef(onComplete); onCompleteRef.current = onComplete;
  const onPartialRef = useRef(onPartial); onPartialRef.current = onPartial;
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selectedScenes.length > 0 && !allSelected;
  }, [selectedScenes.length, allSelected]);
  useEffect(() => () => downloadController.current?.abort(), []);
  async function post(url: string, body: unknown) {
    const action = (body as { action?: string })?.action;
    const invalidResponse = () => new AnalysisRequestError(url.includes("/tasks/")
      ? (zh ? "确认分析的响应中断，提交结果尚未确认。再次点击会核对同一任务，不会新建任务。" : "Confirmation response was interrupted. Retry to check the same task; no new task will be created.")
      : action === "prepare"
        ? (zh ? "读取视频信息时服务返回不完整。" : "The video inspection response was incomplete.")
        : (zh ? "费用报价响应不完整，尚未开始分析。" : "The cost response was incomplete; analysis has not started."), undefined, true);
    let response: Response;
    try {
      response = await fetchWithSessionRefresh(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(action === "prepare" ? 270000 : 30000) });
    } catch { throw invalidResponse(); }
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw invalidResponse();
    if (response.status === 401) throw new AnalysisRequestError(zh ? "登录状态已失效，请重新登录后再开始分析。" : "Your session has expired. Sign in again before starting analysis.", "AUTH_REQUIRED", false, true);
    if (!response.ok && ["PREVIEW_EXPIRED", "PREVIEW_PREPARATION_INTERRUPTED"].includes(data.code)) throw new AnalysisRequestError(zh ? "拆镜预览暂不可用，请点击“重新读取视频”。将复用当前素材，无需再次导入链接或上传。" : "The shot preview is unavailable. Choose Inspect video again to reuse this reference without importing or uploading it again.", data.code, false, true);
    if (!response.ok && data.code === "PREVIEW_PREPARING") throw new AnalysisRequestError(zh ? "同一视频仍在读取中，请稍后重试，将复用读取结果。" : "This video is still being inspected. Retry shortly to reuse its result.", data.code);
    if (!response.ok && ["MEDIA_PREPARATION_FAILED", "MEDIA_STORAGE_CONFIG_INVALID", "MEDIA_PROBE_NOT_CONFIGURED"].includes(data.code)) throw new AnalysisRequestError(zh ? "视频预处理服务暂不可用，尚未开始分析。请稍后重新读取视频。" : "Video preparation is temporarily unavailable. Analysis has not started. Inspect the video again shortly.", data.code);
    if (!response.ok && data.code === "COMMERCIAL_NOT_ENABLED") throw new AnalysisRequestError(zh ? "分析服务暂不可用，尚未开始分析。" : "Analysis is temporarily unavailable and has not started.", data.code, false, true);
    if (!response.ok && data.code === "INVALID_MEDIA_URL") throw new AnalysisRequestError(zh ? "无法读取视频地址，尚未开始分析。请重新上传素材。" : "The video address could not be read. Analysis has not started. Upload the video again.", data.code, false, true);
    if (!response.ok && data.code === "SPLIT_PAYMENT_REQUIRED") throw new Error(zh ? "拆镜需要已购买的平台积分，请充值或选择整段分析。" : "Shot splitting requires purchased credits. Top up or analyze the whole video.");
    if (!response.ok && data.code === "UNSUPPORTED_VIDEO_CODEC") throw new Error(zh ? "视频编码无法解码，未开始分析。请重新导入链接以尝试其他视频版本，或上传 H.264 MP4 文件。" : "The video codec cannot be decoded. Analysis has not started. Reimport the link to try another rendition, or upload an H.264 MP4 file.");
    if (!response.ok && data.code === "INVALID_VIDEO_STREAM") throw new Error(zh ? "无法读取视频画面，未开始分析。请更换素材。" : "The video has no readable picture stream. Analysis has not started. Choose another video.");
    if (!response.ok && data.code === "SCENE_DETECTION_FAILED") throw new Error(zh ? "自动拆镜失败，未开始分析。请重新读取视频或更换素材。" : "Shot detection failed. Analysis has not started. Inspect the video again or choose another video.");
    if (!response.ok && data.code === "NO_USEFUL_SCENES") throw new Error(zh ? "视频仅包含无内容的纯黑或纯白画面，没有可分析的镜头。请更换素材。" : "This video contains only empty black or white frames. Choose a video with visible content.");
    if (!response.ok) throw new AnalysisRequestError(data.code === "INSUFFICIENT_COMMERCIAL_BALANCE" ? (zh ? "可用积分不足，请先充值。" : "Not enough available credits. Please top up.") : data.code === "KIE_KEY_REQUIRED" ? (zh ? "请先配置所选供应商的 API Key。" : "Configure the API key for the selected provider first.") : data.code === "QUOTE_EXPIRED" ? (zh ? "报价已过期，请重新获取费用。" : "This quote has expired. Refresh the cost.") : (zh ? "请求暂未完成，尚未确认的任务不会自动重复提交。" : "The request did not complete. Unconfirmed tasks will not be resubmitted automatically."), data.code, response.status >= 500, response.status >= 400 && response.status < 500);
    if (typeof data.id !== "string" || !data.id) throw invalidResponse();
    if (action === "prepare" && (!Array.isArray(data.scenes) || !data.scenes.length || !Number.isSafeInteger(data.durationUs) || data.durationUs <= 0)) throw invalidResponse();
    if (action === "quote" && (![data.credits, data.splitCredits, data.analysisCredits].every(value => Number.isSafeInteger(value) && value >= 0))) throw invalidResponse();
    if (url.includes("/tasks/") && typeof data.state !== "string") throw invalidResponse();
    return data;
  }
  async function downloadShot(sceneId: string) {
    if (!preparation) throw new Error(zh ? "请先读取视频信息。" : "Inspect the video first.");
    const controller = new AbortController();
    downloadController.current = controller;
    setDownloading(true);
    try {
      return await fetchWithSessionRefresh(`/api/commercial/analysis/${preparation.id}/shots/${encodeURIComponent(sceneId)}`, { method: "POST", cache: "no-store", signal: controller.signal });
    } finally { if (!controller.signal.aborted) setDownloading(false); }
  }
  useEffect(() => {
    if (preparation) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout>;
    let pendingPolls = 0;
    setPreparing(true);
    async function loadPreparation() {
      try {
        if (!preparationRequest.current) preparationRequest.current = post("/api/commercial/analysis", { action: "prepare", ...source, automaticSplit });
        const data = await preparationRequest.current;
        if (cancelled) return;
        const previous = selectionToRestore.current;
        setPreparation(data);
        setSelected(data.scenes.filter(scene => previous === null || previous.some(selected => selected.startUs === scene.startUs && selected.endUs === scene.endUs)).map(scene => scene.id));
        selectionToRestore.current = null;
        setNeedsPreparation(false); setError(""); setPreparing(false);
      } catch (e) {
        if (cancelled) return;
        preparationRequest.current = null;
        // Re-read only unpaid metadata from this same owned reference. Paid confirmation is never retried here.
        if (e instanceof AnalysisRequestError && e.code === "PREVIEW_PREPARING" && pendingPolls++ < 10) {
          retryTimer = setTimeout(() => void loadPreparation(), 2000);
          return;
        }
        if (e instanceof AnalysisRequestError && (e.retryable || ["PREVIEW_EXPIRED", "PREVIEW_PREPARATION_INTERRUPTED"].includes(e.code || "")) && automaticPreviewRetries.current < 2) {
          automaticPreviewRetries.current++;
          retryTimer = setTimeout(() => void loadPreparation(), automaticPreviewRetries.current * 1000);
          return;
        }
        setError(e instanceof Error ? e.message : "Error"); setPreparing(false);
      }
    }
    void loadPreparation();
    return () => { cancelled = true; clearTimeout(retryTimer); };
  }, [refresh]);
  useEffect(() => {
    if (!preparation || taskId || confirmationStarted) return;
    let cancelled = false;
    setQuote(null);
    if (!selected.length) { setQuoting(false); return; }
    setQuoting(true); setError("");
    let timer: ReturnType<typeof setTimeout>;
    async function loadQuote(attempt = 0) {
      try {
        const data = await post("/api/commercial/analysis", { action: "quote", preparationId: preparation!.id, sceneIds: selected, payer: payer === "platform" ? "platform" : automaticSplit ? "byok_split" : "byok", model, modelId: selectedModelId, outputLanguage: source.outputLanguage });
        if (!cancelled) { setQuote({ ...data, requestKey: quoteRequestKey }); setNeedsPreparation(false); setQuoting(false); }
      } catch (e) {
        if (cancelled) return;
        if (e instanceof AnalysisRequestError && ["PREVIEW_EXPIRED", "PREVIEW_PREPARATION_INTERRUPTED"].includes(e.code || "") && automaticPreviewRetries.current < 2) {
          automaticPreviewRetries.current++;
          selectionToRestore.current = selectedScenes;
          preparationRequest.current = null;
          setPreparation(null); setQuote(null); setQuoting(false); setNeedsPreparation(false);
          setPreparing(true); setError(""); setRefresh(value => value + 1);
          return;
        }
        // Only recover unpaid quotes; never retry model inference here.
        if (e instanceof AnalysisRequestError && e.retryable && attempt < 2) {
          timer = setTimeout(() => void loadQuote(attempt + 1), 1000 * (attempt + 1));
          return;
        }
        setError(e instanceof Error ? e.message : "Error"); setQuoting(false);
        if (e instanceof AnalysisRequestError && ["PREVIEW_EXPIRED", "PREVIEW_PREPARATION_INTERRUPTED"].includes(e.code || "")) setNeedsPreparation(true);
        // Keep ordinary price failures and exhausted recovery available for manual retry.
      }
    }
    timer = setTimeout(() => void loadQuote(), 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [preparation, selectionKey, refresh, taskId, payer, selectedModelId, automaticSplit, source.outputLanguage]);
  function changeSelection(ids: string[]) {
    setQuote(null); setQuoting(ids.length > 0); setSelected(ids);
  }
  useEffect(() => {
    if (!quote || taskId || confirmationStarted) return;
    const remaining = quote.expiresAt ? Date.parse(quote.expiresAt) - Date.now() - 30000 : 9 * 60000;
    const timer = setTimeout(() => { setQuote(null); setQuoting(true); setRefresh(value => value + 1); }, Math.max(1000, remaining));
    return () => clearTimeout(timer);
  }, [quote, taskId, confirmationStarted]);
  async function confirmAnalysis() {
    if (busy || preparing || quoting) return;
    if (!quote) {
      if (!preparation || needsPreparation) automaticPreviewRetries.current = 0;
      if (needsPreparation) {
        selectionToRestore.current = selectedScenes;
        preparationRequest.current = null;
        setPreparation(null); setQuote(null); setQuoting(false); setNeedsPreparation(false);
      }
      setError(""); setRefresh(value => value + 1); return;
    }
    setConfirmationStarted(true);
    setBusy(true); setError("");
    try {
        // Keep the same server quote ID even when the confirmation response is lost.
        const data = await post(`/api/commercial/tasks/${quote.id}`, {});
        const startedAt = Date.now();
        setTaskProgress({ phase: "preparing", total: selectedScenes.length, finished: 0, startedAt, checkpointAt: startedAt });
        setTaskId(data.id); setState(data.state);
        setLastSyncedAt(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
      if (e instanceof AnalysisRequestError && e.rejected) {
        setConfirmationStarted(false);
        if (e.code === "QUOTE_EXPIRED") { setQuote(null); setRefresh(value => value + 1); }
      }
    }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!taskId || completed.current) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let missingTerminalBundle = 0;
    async function poll() {
      try {
        const response = await fetchWithSessionRefresh(`/api/commercial/tasks/${taskId}?diagnostics=1`, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) });
        if (response.status === 401) {
          if (!controller.signal.aborted) { setConnection("auth"); setError(zh ? "登录校验失败，无法同步分析进展。请打开任务详情重新验证登录，勿重复提交分析。" : "Session check failed. Open task details to verify your session; do not resubmit analysis."); }
          timer = setTimeout(poll, 15000);
          return;
        }
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (data.id !== taskId || typeof data.state !== "string") throw new Error("Invalid task response");
        if (controller.signal.aborted) return;
        setDiagnostics(data.diagnostics); setLastSyncedAt(Date.now()); setConnection("ok");
        setState(data.state);
        setFailure({ failureCode: data.failureCode, chargedCredits: data.chargedCredits, partial: data.partial, payer: data.payer });
        setError("");
        setTaskProgress(previous => ({
          ...previous,
          phase: data.diagnostics?.stage || data.phase || previous.phase,
          total: data.totalScenes ?? previous.total,
          finished: data.completedScenes ?? previous.finished,
          checkpointAt: Number.isFinite(data.progressUpdatedAt) ? data.progressUpdatedAt : previous.checkpointAt,
        }));
        if (data.bundle && !["completed", "failed"].includes(data.state)) onPartialRef.current?.(data.bundle);
        if (["completed", "failed"].includes(data.state)) {
          if (data.bundle && !completed.current) {
            completed.current = true;
            onCompleteRef.current(data.bundle, data.state === "failed" || data.partial ? taskFailureMessage(data, zh ? "zh" : "en") : undefined);
            return;
          }
          missingTerminalBundle++;
          setError(zh ? "任务已结束，正在读取结果。" : "Task finished; loading results.");
          if (missingTerminalBundle >= 5) {
            setError(zh ? "结果暂时无法读取，请在账户任务中查看。" : "Results are temporarily unavailable. Check the task in your account.");
            return;
          }
        }
      } catch { if (!controller.signal.aborted) { setConnection("error"); setError(zh ? "后台状态同步中断，当前进展尚未确认。任务仍保留在账户中，请勿重复提交。" : "Status sync interrupted. Progress is unconfirmed. Your task remains in your account; do not resubmit."); } }
      if (!controller.signal.aborted) timer = setTimeout(poll, 4000);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [taskId, zh]);
  return <section aria-labelledby="analysis-quote-title" className="min-h-0 p-1 text-foreground">
    <header className="flex items-start justify-between gap-4"><h2 id="analysis-quote-title" className="text-xl font-semibold">{zh ? "镜头选择与费用" : "Shots and analysis cost"}</h2>{!taskId && <button disabled={busy || confirmationStarted} onClick={onClose} title={zh ? "返回素材选择" : "Back to reference"} aria-label={zh ? "返回素材选择" : "Back to reference"} className="flex h-8 w-8 shrink-0 items-center justify-center disabled:opacity-50"><X size={18} /></button>}</header>
    <p className="mt-3 truncate text-sm text-muted-foreground">{source.mediaName}</p>
    {!taskId && <>
      <p className="mt-3 text-sm text-muted-foreground">{modelName} · {payer === "platform" ? (zh ? "平台积分" : "Platform credits") : (zh ? "自带 Key" : "Own key")}</p>
      <p className="mt-3 text-sm">{automaticSplit ? (zh ? "先拆镜，再选择镜头分析。" : "Split first, then select shots to analyze.") : (zh ? "整段分析，不收拆镜费。" : "Whole-video analysis, no splitting fee.")}</p>
      {preparation && <div className="mt-5">
        <p className="mb-3 text-sm">{(preparation.durationUs / 1000000).toFixed(2)}s · {preparation.scenes.length} {zh ? "个镜头" : "shots"}</p>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
          <label className="flex min-h-11 items-center gap-2"><input ref={selectAll} type="checkbox" checked={allSelected} disabled={selectionLocked} onChange={e => changeSelection(e.target.checked ? preparation.scenes.map(scene => scene.id) : [])} />{zh ? "全选" : "Select all"}</label>
          <span role="status" className="text-muted-foreground">{zh ? `已选 ${selectedScenes.length}/${preparation.scenes.length} 个镜头 · ${selectedSeconds.toFixed(2)} 秒` : `${selectedScenes.length}/${preparation.scenes.length} shots selected · ${selectedSeconds.toFixed(2)} sec`}</span>
        </div>
        <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-2">{preparation.scenes.map((scene, index) => <article key={scene.id} aria-label={zh ? `镜头 ${index + 1}` : `Shot ${index + 1}`} className="rounded-lg border border-border bg-background p-3 sm:p-4">
          <div className="mb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
              <label className="flex min-h-9 cursor-pointer items-center gap-2">
                <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" aria-label={zh ? `镜头 ${index + 1}` : `Shot ${index + 1}`} checked={selected.includes(scene.id)} disabled={selectionLocked} onChange={(e) => changeSelection(e.target.checked ? [...selected, scene.id] : selected.filter((id) => id !== scene.id))} />
                <h3 className="text-base font-semibold">{zh ? "镜头" : "Shot"} {String(index + 1).padStart(2, "0")}</h3>
              </label>
              <span className="text-xs text-muted-foreground">{zh ? "待分析" : "Not analyzed"}</span>
              </div>
              <ShotDownloadButton zh={zh} sceneIndex={index + 1} disabled={busy || downloading} onDownload={() => downloadShot(scene.id)} />
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{(scene.startUs / 1000000).toFixed(2)}–{(scene.endUs / 1000000).toFixed(2)}s · {((scene.endUs - scene.startUs) / 1000000).toFixed(2)}s</p>
          </div>
          <SceneVideoPreview mediaUrl={source.mediaUrl} startUs={scene.startUs} endUs={scene.endUs} clipRequestUrl={automaticSplit ? `/api/commercial/analysis/${preparation.id}/shots/${encodeURIComponent(scene.id)}` : undefined} label={zh ? `镜头 ${index + 1} 预览` : `Shot ${index + 1} preview`} zh={zh} onPlay={(video) => {
            if (playingPreview.current !== video) playingPreview.current?.pause();
            playingPreview.current = video;
          }} />
        </article>)}</div>
        {!selectedScenes.length && <p className="mt-2 text-sm text-muted-foreground">{zh ? "请至少选择一个镜头。" : "Select at least one shot."}</p>}
      </div>}
      {quote && <div className="my-5 border-y border-border py-4"><p className="text-2xl font-semibold">{quote.credits} {zh ? "积分" : "credits"}</p><p className="mt-2 text-sm text-muted-foreground">{zh ? `拆镜 ${quote.splitCredits} + 分析 ${quote.analysisCredits}。按成功结果结算。` : `Splitting ${quote.splitCredits} + analysis ${quote.analysisCredits}. Settled by successful results.`}</p>{payer === "byok" && <p className="mt-2 text-sm">{zh ? (isUserProvider(quote.provider) ? `模型费用由你的 ${accountName} 账户承担。` : "模型费用由对应供应商账户承担。") : `Model fees are billed to your ${accountName} account.`}</p>}</div>}
      <div className="mt-5 flex items-stretch">
        <button disabled={busy || downloading || preparing || quoting || (!quote && (!error || (preparation !== null && !selected.length && !needsPreparation)))} onClick={() => void confirmAnalysis()} className="min-h-11 min-w-0 rounded-lg bg-foreground px-3 py-1 text-sm font-semibold leading-tight text-background disabled:opacity-50">{busy ? (zh ? "正在提交…" : "Submitting…") : preparing ? (zh ? "正在读取视频…" : "Inspecting video…") : quoting ? (zh ? "正在计算费用…" : "Calculating cost…") : quote ? (zh ? `确认分析 · ${quote.credits} 积分` : `Confirm analysis · ${quote.credits} credits`) : error ? (preparation && !needsPreparation ? (zh ? "重新获取费用" : "Refresh cost") : (zh ? "重新读取视频" : "Inspect video again")) : (zh ? "确认分析" : "Confirm analysis")}</button>
      </div>
    </>}
    {astra && payer === "platform" && !taskId && <p className="mt-2 text-sm text-muted-foreground">{zh ? `Astra 分析：每镜头 ${ASTRA_ANALYSIS_SCENE_CREDITS} 积分 + 每 2 秒 1 积分（选中镜头总时长向上取整），拆镜费用另计。以确认前报价为准。` : `Astra analysis: ${ASTRA_ANALYSIS_SCENE_CREDITS} credits per shot + 1 credit per 2 seconds (selected duration rounded up). Splitting is separate. Review the quote before confirming.`}</p>}
    {taskId && <><AnalysisTaskProgress zh={zh} state={state} phase={taskProgress.phase} total={taskProgress.total} finished={taskProgress.finished} startedAt={taskProgress.startedAt} checkpointAt={taskProgress.checkpointAt} connection={connection} failure={failure} />
      <AnalysisTaskDetails taskId={taskId} diagnostics={diagnostics} zh={zh} lastSyncedAt={lastSyncedAt} connection={connection} />
    </>}
    {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
  </section>;
}
