"use client";

import { useProviderModels } from "@/components/use-provider-models";
import { useEffect, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { ImageAnalysisQuotePanel, type ImageAnalysisSource } from "@/components/payments/image-analysis-quote-panel";
import { IMAGE_ANALYSIS_PRICES } from "@/lib/billing/image-analysis-pricing";
import { AnalysisQuotePanel } from "@/components/payments/analysis-quote-panel";
import { fetchWithSessionRefresh } from "@/lib/auth/session-fetch";
import { ShotDownloadButton } from "@/components/workflow/shot-download-button";
import { AnalyzedShotPreview } from "@/components/workflow/analyzed-shot-preview";
import { uploadMediaToR2 } from "@/lib/r2-upload-client";
import { ANALYSIS_MAX_BYTES } from "@/lib/media-upload-policy";
import { analysisFailureMessage } from "@/lib/billing/analysis-failure-message";
import { taskFailureMessage, taskSyncInterruptedMessage } from "@/lib/billing/task-failure-message";
import { requiresAnalysisQuote } from "@/lib/workflow/analysis-routing";
import { workflowAnalysisPercent } from "@/lib/workflow/analysis-progress";
import { fetchProjectList } from "@/lib/workflow/project-list-client";
import { listModels } from "@/lib/ai/model-registry";
import { FREE_TRIAL_ANALYSIS_MODEL_ID } from "@/lib/ai/free-trial-model";
import { ownKeyPaymentLabel, type UserProvider } from "@/lib/ai/providers";
import { buildRecreationPrompt } from "@/lib/workflow/recreation-prompt";
import { VideoOverview } from "@/components/workflow/video-overview";
import { LiveCreditBalanceLink } from "@/components/workflow/credit-balance-link";
import { workspaceCopyFor, localizedStatus, localizedVersionLabel } from "@/lib/workflow/interface-copy";
import { extractVideoLink } from "@/lib/media-resolver/video-link-input";
import { LinkImportError, readLinkImportResponse, type LinkImportStage } from "@/lib/media-resolver/import-progress";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Check, ChevronLeft, ChevronRight, Copy, FileUp, Link2, Play, RefreshCw, Trash2, Video, WandSparkles, X } from "lucide-react";

type Project = { id: string; title: string; status: string; updatedAt: string; activeVersionId?: string | null; metadata?: Record<string, unknown> };
type Version = { id: string; label: string; versionNumber: number; kind: string; overview: Record<string, unknown>; remixPrompt?: string | null };
type Scene = { id: string; sceneIndex: number; referenceVideoId?: string | null; startTime: number; endTime: number; duration: number; clipUrl?: string | null; keyframeUrls: string[]; status: string; error?: string | null };
type SceneVersion = {
  id: string;
  projectVersionId: string;
  originalSceneId: string;
  sceneIndex: number;
  story: Record<string, unknown>;
  visual: Record<string, unknown>;
  dialogue: unknown[];
  subtitle: unknown[];
  audio: Record<string, unknown>;
  transition: Record<string, unknown>;
  generationPrompt: string;
  duration: number;
  metadata?: Record<string, unknown>;
  createdAt?: string;
};
type Bundle = {
  project: Project;
  versions: Version[];
  activeVersion: Version | null;
  scenes: Scene[];
  sceneVersions: SceneVersion[];
  allSceneVersions: SceneVersion[];
  referenceVideos?: Array<{ id?: string; sourceUrl: string }>;
};

type ModelOption = { id: string; displayName: string; family: string; provider: string; providerModelId: string; enabled: boolean; experimental?: boolean };
const analysisModels: ModelOption[] = listModels("analysis")
  .filter(model => model.enabled)
  // Prioritize DeepSeek in the analysis dropdown only; keep other models
  // in their existing order and leave the selected/default model unchanged.
  .sort((a, b) =>
    Number(b.id === "analysis-deepseek-v4-1-flash") -
    Number(a.id === "analysis-deepseek-v4-1-flash")
  );
type ModelMode = "auto" | "manual";
type ModelPriority = "fast" | "balanced" | "best_quality" | "lowest_cost";
type AnalysisProgressPhase = "upload" | "project" | "analysis" | "complete";
type AnalysisProgressState = {
  phase: AnalysisProgressPhase;
  percent: number;
  label: string;
  detail: string;
  indeterminate?: boolean;
  startedAt?: number;
  automaticSplit?: boolean;
  mediaType?: "video" | "image";
};
type MediaInputMode = "upload" | "link";
type LinkedMediaPlatform = "tiktok" | "douyin" | "bilibili";
type PreparedMedia = {
  url: string;
  filename: string;
  key?: string;
  mediaType: "video" | "image";
  title?: string;
  platform?: LinkedMediaPlatform;
};
type CreditStatus = {
  linkImports?: { total: number; used: number; remaining: number };
  commercialConsumptionEnabled?: boolean;
  balance: number;
  hasUserApiKey?: boolean;
  byokProvider?: UserProvider;
  commercial?: { enabled: boolean; credits?: number; rewrites?: number; heldRewrites?: number };
  mode: "byok" | "platform_credits" | "trial";
  hasPaidVideoAnalysis?: boolean;
  trial: { limit: number; used: number; remaining: number; isAdmin: boolean };
};

const linkedPlatformLabels: Record<LinkedMediaPlatform, string> = {
  tiktok: "TikTok",
  douyin: "抖音",
  bilibili: "Bilibili",
};

function detectLinkedPlatform(value: string): LinkedMediaPlatform | null {
  try {
    const hostname = new URL(extractVideoLink(value)).hostname.toLowerCase();
    if (hostname === "tiktok.com" || hostname.endsWith(".tiktok.com")) return "tiktok";
    if (["douyin.com", "iesdouyin.com", "amemv.com"].some((host) => hostname === host || hostname.endsWith(`.${host}`))) return "douyin";
    if (["bilibili.com", "b23.tv"].some((host) => hostname === host || hostname.endsWith(`.${host}`))) return "bilibili";
  } catch {}
  return null;
}

type Props = {
  initialProjectId?: string | null;
  onSendToGenerate: (payload: { prompt: string; projectId: string; sceneId: string; versionId: string; duration?: number; modelId?: string; hiddenReferenceImageUrl?: string }) => void;
};

const projectsCacheKey = "prompt-lens-workflow-projects";
const workflowLabels = {
  zh: {
    copy: "复制",
    copied: "已复制",
    previousVersion: "上一版脚本",
    nextVersion: "下一版脚本",
    noDetectedData: "暂未检测到数据。",
    fallbackTitle: "AI 分析未完成",
    fallbackReason: "原因",
    fallbackUnavailable: "AI 分析服务暂不可用",
    fallbackAction: "暂时没有生成可用的提示词，请检查设置中的接口密钥或联系客服。",
    sections: {
      visual: "画面复刻",
      action: "角色/动作",
      camera: "镜头语言",
      style: "光线/色彩/风格",
      story: "剧情作用",
      dialogue: "台词/字幕",
      audio: "音频",
      edit: "剪辑提示",
    },
  },
  en: {
    copy: "Copy",
    copied: "Copied",
    previousVersion: "Previous version",
    nextVersion: "Next version",
    noDetectedData: "No detected data yet.",
    fallbackTitle: "AI analysis is incomplete",
    fallbackReason: "Reason",
    fallbackUnavailable: "AI analysis service is temporarily unavailable",
    fallbackAction: "No usable visual breakdown or recreatable prompt was generated. Check KIE API Key / BYOK_ENCRYPTION_KEY / platform analysis key settings.",
    sections: {
      visual: "Visual recreation",
      action: "Character / Action",
      camera: "Camera language",
      style: "Lighting / Color / Style",
      story: "Story purpose",
      dialogue: "Dialogue / Subtitles",
      audio: "Audio",
      edit: "Editing notes",
    },
  },
};

function workflowCopyFor(locale: string) {
  return locale === "en" ? workflowLabels.en : workflowLabels.zh;
}

function cachedProjects() {
  try {
    const raw = window.localStorage.getItem(projectsCacheKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Project[]) : [];
  } catch {
    return [];
  }
}

function cacheProjects(projects: Project[]) {
  try {
    window.localStorage.setItem(projectsCacheKey, JSON.stringify(projects));
  } catch {}
}

function shouldAttachHiddenReferenceImage(sceneVersion: SceneVersion, promptDraft: string) {
  const metadata = sceneVersion.metadata || {};
  const versionKind = typeof metadata.versionKind === "string" ? metadata.versionKind : "";
  const hasScriptRewrite =
    versionKind === "rewrite" ||
    typeof metadata.rewriteInstruction === "string" ||
    typeof metadata.previousSceneVersionId === "string" ||
    typeof metadata.remixPrompt === "string" ||
    typeof metadata.sourceSceneVersionId === "string";
  if (hasScriptRewrite) return false;

  return promptDraft.trim() === buildRecreationPrompt(sceneVersion).trim();
}

function formatTime(seconds: number) {
  const safe = Math.max(0, seconds || 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${mins}:${secs.toString().padStart(2, "0")}${tenths ? `.${tenths}` : ""}`;
}



function getVideoDuration(file: File) {
  return new Promise<number>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const duration = video.duration;
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("无法读取视频时长，请换一个视频文件。"));
    };
    video.src = url;
  });
}
function sceneStatusLabel(locale: string, scene?: Scene, sceneVersion?: SceneVersion) {
  const provider = sceneVersion?.metadata?.analysisProvider;
  if (scene?.status === "completed") return locale === "en" ? "Analyzed" : "已分析";
  if (scene?.status === "processing") return locale === "en" ? "Analyzing" : "分析中";
  return localizedStatus(scene?.status, locale, provider === "fallback");
}

const analysisProgressSteps: Array<{ phase: AnalysisProgressPhase; percent: number }> = [
  { phase: "upload", percent: 45 },
  { phase: "project", percent: 60 },
  { phase: "analysis", percent: 95 },
  { phase: "complete", percent: 100 },
];

function AnalysisProgressPanel({ progress, automaticSplit, mediaType }: { progress: AnalysisProgressState; automaticSplit: boolean; mediaType: string | null }) {
  const zh = useLocale() !== "en";
  const split = progress.automaticSplit ?? automaticSplit;
  const image = (progress.mediaType || mediaType) === "image";
  const stepLabels = zh ? ["上传素材", "创建项目", image ? "图片分析" : split ? "拆镜分析" : "整段分析", "生成提示词"] : ["Upload reference", "Create project", image ? "Analyze image" : split ? "Analyze shots" : "Analyze whole video", "Prepare prompts"];
  const currentStepIndex = Math.max(0, analysisProgressSteps.findIndex((step) => step.phase === progress.phase));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!progress.startedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [progress.startedAt]);
  const elapsed = Math.max(0, Math.floor((now - (progress.startedAt || now)) / 1000));

  return (
    <div data-testid="workflow-analysis-progress" className="flex min-h-[520px] flex-col justify-center">
      <div className="mx-auto w-full max-w-2xl rounded-2xl border border-border bg-background p-5 shadow-sm">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#D97757]">{zh ? "分析进度" : "Analysis progress"}</p>
            <h2 className="mt-2 text-2xl font-semibold text-foreground">{progress.label}</h2>
            <p aria-live="polite" className="mt-2 text-sm leading-relaxed text-muted-foreground">{progress.detail}</p>
            {progress.startedAt ? <p className="mt-2 text-xs text-muted-foreground">{zh ? `已等待 ${elapsed} 秒` : `Elapsed ${elapsed}s`}{elapsed >= 30 ? (zh ? " · 请勿重复提交" : " · Do not submit again") : ""}</p> : null}
          </div>
          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-[#D97757]/10 text-xl font-semibold text-[#D97757]">
            {progress.indeterminate ? <Spinner size="sm" /> : `${progress.percent}%`}
          </div>
        </div>

        {!progress.indeterminate ? <div className="mt-6">
          <div role="progressbar" aria-label={zh ? "分析进度" : "Analysis progress"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent} className="h-3 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-[#D97757] shadow-[0_0_18px_rgba(217,119,87,0.35)] transition-all duration-500"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <div className="mt-2 flex justify-between text-xs text-muted-foreground">
            <span>0%</span>
            <span>100%</span>
          </div>
        </div> : null}

        <div className="mt-6 grid gap-3 sm:grid-cols-4">
          {analysisProgressSteps.map((step, index) => {
            const isDone = index < currentStepIndex || progress.phase === "complete";
            const isActive = step.phase === progress.phase && progress.phase !== "complete";
            return (
              <div
                key={step.phase}
                className={cn(
                  "rounded-xl border px-3 py-3",
                  isDone || isActive ? "border-[#D97757]/30 bg-[#D97757]/10" : "border-border bg-card"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={cn("text-xs font-semibold", isDone || isActive ? "text-[#D97757]" : "text-muted-foreground")}>
                    {stepLabels[index]}
                  </span>
                  {isDone ? <Check className="h-4 w-4 text-[#D97757]" /> : isActive ? <Spinner size="sm" /> : null}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">{progress.indeterminate ? (isActive ? (zh ? "处理中" : "In progress") : (zh ? "等待中" : "Waiting")) : `${step.percent}%`}</p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function VideoWorkflowCreate({ onSendToGenerate, initialProjectId }: Props) {
  const locale = useLocale();
  const copy = workflowCopyFor(locale);
  const ui = workspaceCopyFor(locale);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptSaveTimersRef = useRef<Record<string, number>>({});
  const [projects, setProjects] = useState<Project[]>([]);
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const scriptDirtyRef = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [mediaInputMode, setMediaInputMode] = useState<MediaInputMode>("upload");
  const [preferredUploadAnalysisMode, setUploadAnalysisMode] = useState<"whole" | "split">("split");
  const [sourceUrl, setSourceUrl] = useState("");
  const linkImportRequestRef = useRef<{ url: string; id: string } | null>(null);
  const [preview, setPreview] = useState("");
  const [mediaType, setMediaType] = useState<"video" | "image" | null>(null);
  const [title, setTitle] = useState("Untitled video project");
  const [progress, setProgress] = useState("");
  const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgressState | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState("");
  const [isDraggingUpload, setIsDraggingUpload] = useState(false);
  const [rewritingSceneId, setRewritingSceneId] = useState("");
  const [sceneDrafts, setSceneDrafts] = useState<Record<string, string>>({});
  const [rewriteDrafts, setRewriteDrafts] = useState<Record<string, string>>({});
  const [selectedSceneVersionIndexes, setSelectedSceneVersionIndexes] = useState<Record<string, number>>({});
  const [copiedSceneVersionId, setCopiedSceneVersionId] = useState("");
  const [analysisModelValue, setAnalysisModelValue] = useState("analysis-deepseek-v4-1-flash");
  const [analysisPayer, setAnalysisPayer] = useState<"platform" | "byok">("platform");
  const [analysisQuoteLocked, setAnalysisQuoteLocked] = useState(false);
  const [analysisTaskId, setAnalysisTaskId] = useState("");
  const [retryingSceneId, setRetryingSceneId] = useState("");
  const [retryQuote, setRetryQuote] = useState<{ id: string; sceneVersionId: string; projectId: string; credits: number; expiresAt: string } | null>(null);
  const retryBusy = useRef(false);
  const retriedScene = useRef("");
  const [retryConfirmationPending, setRetryConfirmationPending] = useState(false);
  const [analysisOutputLanguage, setAnalysisOutputLanguage] = useState<"zh" | "en">(locale === "en" ? "en" : "zh");
  const [creditStatus, setCreditStatus] = useState<CreditStatus | null>(null);

  useEffect(() => {
    const refresh = () => { void loadCreditStatus(); };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("credits-updated", refresh);
    window.addEventListener("promptlens:provider-change", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("credits-updated", refresh);
      window.removeEventListener("promptlens:provider-change", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const [commercialSource, setCommercialSource] = useState<{ projectId: string; mediaUrl: string; mediaName: string; outputLanguage: "zh" | "en"; automaticSplit: boolean; payer: "platform" | "byok"; modelId: string } | null>(null);
  const canSplitUpload = Boolean(creditStatus?.commercialConsumptionEnabled && (creditStatus.commercial?.credits ?? 0) > 0);
  const [imageQuoteSource, setImageQuoteSource] = useState<ImageAnalysisSource | null>(null);
  const paidImage = mediaType === "image" && analysisPayer === "platform";
  const usesFreeTrialModel = creditStatus?.mode === "trial" && mediaType !== "image" && !canSplitUpload;
  const uploadAnalysisMode = canSplitUpload ? preferredUploadAnalysisMode : "whole";
  const showAnalysisPayer = Boolean(creditStatus?.commercialConsumptionEnabled && (mediaType === "image" || canSplitUpload || creditStatus.hasUserApiKey || creditStatus.mode !== "trial"));
  useEffect(() => {
    if (paidImage && !(analysisModelValue in IMAGE_ANALYSIS_PRICES)) setAnalysisModelValue("analysis-deepseek-v4-1-flash");
  }, [paidImage, analysisModelValue]);
  const hiapiAnalysis = analysisPayer === "byok" && creditStatus?.byokProvider === "hiapi";
  // Start the permission check while the user is still on platform credits.
  const prefetchHiapiAnalysis = showAnalysisPayer && creditStatus?.byokProvider === "hiapi" && creditStatus.hasUserApiKey;
  const analysisCatalog = useProviderModels(hiapiAnalysis || prefetchHiapiAnalysis ? "hiapi" : "kie", "analysis", locale);
  const visibleAnalysisModels = hiapiAnalysis ? analysisCatalog.models || [] : paidImage ? analysisModels.filter(model => model.id in IMAGE_ANALYSIS_PRICES) : analysisModels;
  const analysisModelsUnavailable = hiapiAnalysis && (analysisCatalog.loading || Boolean(analysisCatalog.error) || !analysisCatalog.models?.length);
  useEffect(() => {
    if (hiapiAnalysis && analysisCatalog.models?.length && !analysisCatalog.models.some(model => model.id === analysisModelValue)) setAnalysisModelValue(analysisCatalog.models[0].id);
  }, [hiapiAnalysis, analysisCatalog.models, analysisModelValue]);
  const [rewritePayer, setRewritePayer] = useState<"included" | "byok">("included");
  const rewriteRequestsRef = useRef<Record<string, { fingerprint: string; id: string }>>({});
  const rewriteBusyRef = useRef(false);
  const modelPriority: ModelPriority = "balanced";
  const linkedPlatform = detectLinkedPlatform(sourceUrl);
  function changeAnalysisPayer(payer: "platform" | "byok") {
    if (analysisQuoteLocked || analysisTaskId) return;
    setAnalysisPayer(payer);
    if (payer === "platform" && !analysisModels.some(model => model.id === analysisModelValue)) {
      const defaultModelId = "analysis-deepseek-v4-1-flash";
      setAnalysisModelValue(defaultModelId);
      setCommercialSource(source => source ? { ...source, payer, modelId: defaultModelId } : null);
    } else {
      setCommercialSource(source => source ? { ...source, payer } : null);
    }
  }

  useEffect(() => {
    const cached = cachedProjects();
    if (cached.length) setProjects(cached);
    void loadProjects();
    void loadCreditStatus();

    return () => {
      Object.values(promptSaveTimersRef.current).forEach(window.clearTimeout);
    };
  }, []);

  useEffect(() => {
    if (!initialProjectId) return;
    const controller = new AbortController();
    void loadProject(initialProjectId, controller.signal).catch(() => {
      if (!controller.signal.aborted) setError(locale === "en" ? "Unable to load this project. Please retry." : "项目暂时无法加载，请重试。");
    });
    return () => controller.abort();
  }, [initialProjectId]);

  useEffect(() => {
    setSceneDrafts(current => {
      const drafts: Record<string, string> = {};
      bundle?.allSceneVersions.forEach((scene) => {
        drafts[scene.id] = current[scene.id] ?? buildRecreationPrompt(scene);
      });
      return drafts;
    });
  }, [bundle?.activeVersion?.id, bundle?.allSceneVersions]);
  const projectMediaType = bundle?.project.metadata?.mediaType === "image" ? "image" : "video";

  async function loadProjects(options: { force?: boolean } = {}) {
    setProjectsLoading(true);
    setProjectsError("");
    try {
      const nextProjects = await fetchProjectList<Project>(Boolean(options.force), locale !== "en");
      setProjects(nextProjects);
      cacheProjects(nextProjects);
    } catch (err) {
      setProjectsError(err instanceof Error ? err.message : (locale === "en" ? "Projects are temporarily unavailable." : "项目列表暂时无法加载。"));
    } finally {
      setProjectsLoading(false);
    }
  }

  async function loadCreditStatus() {
    try {
      const response = await fetchWithSessionRefresh("/api/credits/me", { cache: "no-store" });
      if (!response.ok) throw new Error("Credit status unavailable");
      const data = await response.json().catch(() => null);
      if (!data) throw new Error("Invalid credit status");
      const status = data as CreditStatus;
      setCreditStatus(status);
      return status;
    } catch {
      return null;
    }
  }
  function analysisSelectionPayload() {
    if (usesFreeTrialModel) {
      return { modelMode: "manual" as ModelMode, modelId: FREE_TRIAL_ANALYSIS_MODEL_ID, modelPriority, outputLanguage: analysisOutputLanguage };
    }
    const manualModelId = analysisModelValue;
    return {
      modelMode: "manual" as ModelMode,
      modelId: manualModelId || undefined,
      modelPriority,
      outputLanguage: analysisOutputLanguage,
    };
  }

  function rewriteSelectionPayload() {
    const manualModelId = analysisModelValue;
    return {
      modelMode: "manual" as ModelMode,
      modelId: manualModelId || undefined,
      modelPriority,
      outputLanguage: analysisOutputLanguage,
    };
  }

  async function readJsonResponse(response: Response, fallback: string) {
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(data?.error || `${fallback} (${response.status})`);
    }
    return data;
  }
  async function loadProject(projectId: string, signal?: AbortSignal) {
    if (retryBusy.current || retryConfirmationPending || analysisTaskId) return;
    if (scriptDirtyRef.current && projectId !== bundle?.project.id && !window.confirm(locale === "en" ? "The script has unsaved changes or an operation in progress. Switch projects? Local edits are kept on this device." : "脚本有未保存修改或正在处理的操作，确定切换项目？本机编辑稿会保留。")) return;
    setError("");
    const response = await fetchWithSessionRefresh(`/api/workflow/projects/${encodeURIComponent(projectId)}`, { signal, cache: "no-store" });
    const data = await response.json();
    if (signal?.aborted) return;
    if (!response.ok) {
      setError(data.error || "Failed to load project");
      return;
    }
    setBundle(data);
    setAnalysisTaskId(data.project?.status === "analyzing" && typeof data.project?.metadata?.analysisTaskId === "string" ? data.project.metadata.analysisTaskId : "");
    setLoading(data.project?.status === "analyzing" && typeof data.project?.metadata?.analysisTaskId === "string");
  }

  useEffect(() => {
    if (!analysisTaskId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true);
    async function poll() {
      try {
        const response = await fetchWithSessionRefresh(`/api/commercial/tasks/${analysisTaskId}`, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if ([401, 403, 404].includes(response.status)) {
            setAnalysisTaskId(""); setLoading(false);
            setError(locale === "en" ? "Unable to access this task. Verify your login and open the original task; do not resubmit." : "暂时无法访问此任务，请验证登录后打开原任务查看，勿重复提交。");
            return;
          }
          throw new Error(data.error || "Task status unavailable");
        }
        setError("");
        if (data.bundle) setBundle(data.bundle);
        if (["completed", "failed"].includes(data.state)) {
          if (retriedScene.current) {
            const sceneId = retriedScene.current;
            setSceneDrafts(current => { const next = { ...current }; delete next[sceneId]; return next; });
            retriedScene.current = "";
          }
          setError(data.state === "failed" || data.partial ? taskFailureMessage(data, locale) : "");
          setAnalysisTaskId(""); setLoading(false); setAnalysisProgress(null);
          setProgress(data.state === "completed" ? "分析完成" : "分析失败");
          void loadProjects({ force: true }); void loadCreditStatus();
          return;
        }
        const detail = data.phase === "saving" ? (locale === "en" ? "Saving analysis results" : "正在保存分析结果")
          : data.totalScenes ? (locale === "en" ? `${data.completedScenes}/${data.totalScenes} shots processed` : `已处理 ${data.completedScenes}/${data.totalScenes} 个镜头`) : (locale === "en" ? "Preparing media" : "正在准备素材");
        setAnalysisProgress({ phase: "analysis", percent: workflowAnalysisPercent({ phase: data.phase, total: data.totalScenes || 0, finished: data.completedScenes || 0 }), label: locale === "en" ? "AI analysis" : "AI 分析", detail, startedAt: data.startedAt, automaticSplit: data.automaticSplit, mediaType: data.mediaType });
      } catch {
        if (controller.signal.aborted) return;
        setError(taskSyncInterruptedMessage(locale));
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 4000);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [analysisTaskId]);

  async function handleDeleteProject(projectId: string) {
    const response = await fetchWithSessionRefresh(`/api/workflow/projects/${projectId}`, { method: "DELETE" });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || "Failed to delete project");
  }

  async function handleFile(nextFile: File) {
    const type = nextFile.type.startsWith("video/") ? "video" : nextFile.type.startsWith("image/") ? "image" : null;
    if (!type) {
      setError(locale === "en" ? "Upload a video or an image." : "请上传视频或图片。");
      return;
    }

    if (!nextFile.size || nextFile.size > ANALYSIS_MAX_BYTES[type]) {
      setError(locale === "zh" ? `文件须大于 0 字节且不超过 ${ANALYSIS_MAX_BYTES[type] / 1024 / 1024}MB。` : `File must be non-empty and no larger than ${ANALYSIS_MAX_BYTES[type] / 1024 / 1024}MB.`);
      return;
    }
    if (type === "video") {
      try {
        const duration = await getVideoDuration(nextFile);
        if (!Number.isFinite(duration) || duration <= 0) {
          setError(locale === "en" ? "Cannot read the video duration. Try another video file." : "无法读取视频时长，请换一个视频文件。");
          return;
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "无法读取视频时长，请换一个视频文件。");
        return;
      }
    }

    if (preview) URL.revokeObjectURL(preview);
    setFile(nextFile);
    setMediaInputMode("upload");
    setMediaType(type);
    setPreview(URL.createObjectURL(nextFile));
    setTitle(nextFile.name.replace(/\.[^.]+$/, "") || (type === "image" ? "Image analysis" : "Video analysis"));
    setAnalysisProgress(null);
    setError("");
  }

  function clearSelectedMedia() {
    if (preview) URL.revokeObjectURL(preview);
    setFile(null);
    setMediaType(null);
    setPreview("");
    setProgress("");
    setAnalysisProgress(null);
    setError("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }
  function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDraggingUpload(false);
    const droppedFile = event.dataTransfer.files?.[0];
    if (droppedFile) void handleFile(droppedFile);
  }

  async function resolveLinkedMedia(): Promise<PreparedMedia> {
    const url = extractVideoLink(sourceUrl);
    if (linkImportRequestRef.current?.url !== url) linkImportRequestRef.current = { url, id: crypto.randomUUID() };
    const startedAt = Date.now();
    const reportStage = (stage: LinkImportStage) => {
      const messages = {
        "checking-worker": locale === "en" ? ["Connecting media service", "Checking download service availability"] : ["连接媒体服务", "正在检查下载服务是否就绪"],
        resolving: locale === "en" ? ["Resolving video link", "Requesting video and audio addresses"] : ["解析视频链接", "正在获取视频和音频下载地址"],
        saving: locale === "en" ? ["Downloading and saving video", "Downloading media, merging audio and saving the file"] : ["下载并保存视频", "正在下载素材、合并音视频并保存到存储桶"],
      };
      const [label, detail] = messages[stage];
      setProgress(label);
      setAnalysisProgress({ phase: "upload", percent: 0, label, detail, indeterminate: true, startedAt });
    };
    reportStage("checking-worker");
    let data: Record<string, unknown>;
    try {
      const response = await fetchWithSessionRefresh("/api/media/resolve-link", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
        body: JSON.stringify({ url, requestId: linkImportRequestRef.current.id }),
      });
      data = await readLinkImportResponse(response, reportStage);
    } catch (error) {
      if (error instanceof LinkImportError && ["LINK_IMPORT_RETRY_NEW_REQUEST", "LINK_IMPORT_FAILED", "LINK_RESOLVER_NOT_CONFIGURED"].includes(error.code || "")) linkImportRequestRef.current = null;
      throw error;
    }
    if (typeof data.mediaUrl !== "string") throw new Error(locale === "en" ? "Invalid imported media" : "导入结果无效");
    return {
      url: data.mediaUrl,
      filename: typeof data.filename === "string" ? data.filename : `${data.platform || "linked"}-video.mp4`,
      key: typeof data.storageKey === "string" ? data.storageKey : undefined,
      mediaType: "video",
      title: typeof data.title === "string" ? data.title : undefined,
      platform: data.platform as LinkedMediaPlatform,
    };
  }

  async function startBreakdown() {
    if (retryBusy.current || retryConfirmationPending || analysisTaskId) return;
    const isLinkedMedia = mediaInputMode === "link";
    const automaticSplit = isLinkedMedia || (mediaType === "video" && uploadAnalysisMode === "split");
    if ((!isLinkedMedia && (!file || !mediaType)) || (isLinkedMedia && (!sourceUrl.trim() || !linkedPlatform))) return;
    setLoading(true);
    setError("");
    const selectedMediaType = isLinkedMedia ? "video" : mediaType!;
    const mediaLabel = selectedMediaType === "image" ? "图片" : "视频";
    setProgress(locale === "en" ? (isLinkedMedia ? "Importing video link" : "Uploading reference") : (isLinkedMedia ? "正在导入视频链接" : "正在上传参考素材"));
    setAnalysisProgress({
      phase: "upload",
      percent: 5,
      indeterminate: isLinkedMedia,
      startedAt: isLinkedMedia ? Date.now() : undefined,
      label: locale === "en" ? (isLinkedMedia ? "Import video" : "Upload reference") : (isLinkedMedia ? "读取视频链接" : "上传素材"),
      detail: locale === "en" ? "Preparing your reference for analysis." : (isLinkedMedia ? `正在读取 ${linkedPlatformLabels[linkedPlatform!]} 视频并保存素材` : `正在上传${mediaLabel}到存储服务`),
    });
    try {
      const latestStatus = await loadCreditStatus() || creditStatus;
      if (automaticSplit && (!latestStatus?.commercialConsumptionEnabled || (latestStatus.commercial?.credits ?? 0) <= 0)) {
        throw new Error(locale === "en" ? "Shot splitting requires purchased credits. Top up or analyze the whole video." : "拆镜需要已购买的平台积分，请充值或选择整段分析。");
      }
      if (latestStatus?.commercialConsumptionEnabled && (selectedMediaType === "image" || automaticSplit || latestStatus.mode !== "trial") && analysisPayer === "byok" && !latestStatus.hasUserApiKey) {
        throw new Error(locale === "en" ? "Configure your own API key in Settings first." : "请先在设置中配置自己的 API Key。");
      }
      if (isLinkedMedia && (!latestStatus?.commercialConsumptionEnabled || (latestStatus.linkImports?.remaining ?? 0) < 1)) {
        throw new Error(locale === "en" ? "Your account has no included video link imports remaining. Top up or upload a file." : "当前账号的套餐视频链接导入次数不足，请充值或改用本地文件上传。");
      }
      const prepared: PreparedMedia = isLinkedMedia
        ? await resolveLinkedMedia()
        : await uploadMediaToR2(file!, (percentage) => {
            const uploadPercent = Math.round(percentage);
            setProgress(locale === "en" ? `Uploading ${uploadPercent}%` : `正在上传 ${uploadPercent}%`);
            setAnalysisProgress({
              phase: "upload",
              percent: Math.max(5, Math.min(45, Math.round(uploadPercent * 0.45))),
              label: locale === "en" ? "Upload reference" : "上传素材",
              detail: locale === "en" ? `Uploading reference · ${uploadPercent}%` : `正在上传${mediaLabel} ${uploadPercent}%`,
            });
          }).then((upload) => ({
            url: upload.url,
            filename: upload.filename,
            key: upload.key,
            mediaType: upload.mediaType,
          }));
      const preparedTitle = prepared.title?.trim() || title;
      if (prepared.title) setTitle(prepared.title);
      setProgress(locale === "en" ? "Creating project" : "正在创建项目");
      setAnalysisProgress({
        phase: "project",
        percent: 55,
        label: locale === "en" ? "Create project" : "创建项目",
        detail: locale === "en" ? "Setting up your analysis project." : "正在创建可编辑的分析项目",
      });
      const projectRes = await fetchWithSessionRefresh("/api/workflow/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: preparedTitle }),
      });
      const projectData = await readJsonResponse(projectRes, "Project creation failed");
      setBundle(null);
      if (prepared.mediaType === "image" && analysisPayer === "platform") {
        setImageQuoteSource({ projectId: projectData.project.id, mediaUrl: prepared.url, mediaName: prepared.filename, outputLanguage: analysisOutputLanguage, modelId: analysisModelValue });
        setAnalysisQuoteLocked(true); setAnalysisProgress(null); setProgress(""); return;
      }
      if (automaticSplit || (prepared.mediaType === "video" && latestStatus?.commercialConsumptionEnabled && ((latestStatus.commercial?.credits ?? 0) > 0 || latestStatus.mode !== "trial") && analysisPayer === "platform") || requiresAnalysisQuote({ commercialEnabled: Boolean(latestStatus?.commercialConsumptionEnabled), mediaType: prepared.mediaType, mode: latestStatus?.mode || "trial", automaticSplit, trialRemaining: latestStatus?.trial.remaining || 0 })) {
        setCommercialSource({ projectId: projectData.project.id, mediaUrl: prepared.url, mediaName: prepared.filename, outputLanguage: analysisOutputLanguage, automaticSplit, payer: analysisPayer, modelId: analysisModelValue });
        setAnalysisProgress(null);
        setProgress("");
        return;
      }

      setProgress(locale === "en" ? "Analyzing reference" : "正在分析参考素材");
      setAnalysisProgress({
        phase: "analysis",
        percent: 60,
        label: locale === "en" ? "Analyze reference" : (prepared.mediaType === "image" ? "图片分析" : "视频分析"),
        detail: locale === "en" ? "Extracting visual details, camera movement and recreation prompts." : (prepared.mediaType === "image" ? "正在提取画面结构和复刻提示词" : "正在提取画面、动作、光线和复刻提示词"),
      });
      const breakdownRes = await fetchWithSessionRefresh(`/api/workflow/projects/${projectData.project.id}/breakdown`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mediaUrl: prepared.url, mediaName: prepared.filename, storageKey: prepared.key, mediaType: prepared.mediaType, ...(showAnalysisPayer ? { payer: analysisPayer } : {}), ...analysisSelectionPayload() }),
      });
      const breakdownData = await readJsonResponse(breakdownRes, "Breakdown failed");
      if (!breakdownData.taskId) throw new Error("Analysis task was not created");
      setAnalysisTaskId(breakdownData.taskId);
      void loadProjects({ force: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Workflow failed";
      setError(message === "Failed to fetch" ? "网络请求失败：请检查上传服务、视频拆解服务或本地开发服务是否正常运行。" : message);
      setProgress("");
      setAnalysisProgress(null);
    } finally {
      setLoading(false);
      if (isLinkedMedia) void loadCreditStatus();
    }
  }

  function updateSceneDraft(scene: SceneVersion, prompt: string) {
    setSceneDrafts((drafts) => ({ ...drafts, [scene.id]: prompt }));
    schedulePromptAutosave(scene, prompt);
  }

  function schedulePromptAutosave(scene: SceneVersion, prompt: string) {
    const existingTimer = promptSaveTimersRef.current[scene.id];
    if (existingTimer) window.clearTimeout(existingTimer);

    promptSaveTimersRef.current[scene.id] = window.setTimeout(() => {
      delete promptSaveTimersRef.current[scene.id];
      void savePrompt(scene, prompt);
    }, 800);
  }

  async function savePrompt(scene: SceneVersion, prompt: string) {
    if (!bundle) return;
    setError("");
    try {
      const response = await fetchWithSessionRefresh(`/api/workflow/projects/${bundle.project.id}/scenes/${scene.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generationPrompt: prompt || scene.generationPrompt }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Auto save failed");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Auto save failed");
    }
  }

  async function rewriteScene(scene: SceneVersion) {
    if (!bundle || rewriteBusyRef.current) return;
    const instruction = rewriteDrafts[scene.id]?.trim();
    if (!instruction) return;
    rewriteBusyRef.current = true;
    setRewritingSceneId(scene.id);
    setError("");
    try {
      const payload = { instruction, currentPrompt: sceneDrafts[scene.id] ?? buildRecreationPrompt(scene), ...rewriteSelectionPayload(), ...(creditStatus?.commercial?.enabled ? { payer: rewritePayer } : {}) };
      const fingerprint = JSON.stringify(payload);
      const pendingStorageKey = `promptlens:rewrite:${bundle.project.id}:${scene.id}`;
      try { const saved = JSON.parse(localStorage.getItem(pendingStorageKey) || "null"); if (saved?.fingerprint === fingerprint && typeof saved.id === "string") rewriteRequestsRef.current[scene.id] = saved; } catch { /* Storage may be unavailable. */ }
      if (rewriteRequestsRef.current[scene.id]?.fingerprint !== fingerprint) rewriteRequestsRef.current[scene.id] = { fingerprint, id: crypto.randomUUID() };
      try { localStorage.setItem(pendingStorageKey, JSON.stringify(rewriteRequestsRef.current[scene.id])); } catch { /* Keep the in-memory request. */ }
      const response = await fetchWithSessionRefresh(`/api/workflow/projects/${bundle.project.id}/scenes/${scene.id}/rewrite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, requestId: rewriteRequestsRef.current[scene.id].id }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (data.final === true) { delete rewriteRequestsRef.current[scene.id]; try { localStorage.removeItem(pendingStorageKey); } catch {} }
        throw new Error(data.error || "Rewrite failed");
      }
      delete rewriteRequestsRef.current[scene.id];
      try { localStorage.removeItem(pendingStorageKey); } catch {}
      if (data.scene?.id && data.scene?.originalSceneId) {
        setSelectedSceneVersionIndexes((indexes) => ({ ...indexes, [data.scene.originalSceneId]: Number.MAX_SAFE_INTEGER }));
      }
      setRewriteDrafts((drafts) => ({ ...drafts, [scene.id]: "" }));
      await loadCreditStatus();
      await loadProject(bundle.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rewrite failed");
    } finally {
      rewriteBusyRef.current = false;
      setRewritingSceneId("");
      void loadCreditStatus();
    }
  }

  async function retryFailedScene(scene: SceneVersion) {
    if (!bundle || retryBusy.current || commercialSource || analysisTaskId || loading) return;
    if (retryConfirmationPending && (retryQuote?.sceneVersionId !== scene.id || retryQuote.projectId !== bundle.project.id)) return;
    const parentId = bundle.project.metadata?.analysisTaskId;
    if (typeof parentId !== "string") return;
    retryBusy.current = true;
    setRetryingSceneId(scene.id); setError("");
    try {
      if (!retryQuote || retryQuote.sceneVersionId !== scene.id || retryQuote.projectId !== bundle.project.id) {
        const response = await fetchWithSessionRefresh("/api/commercial/analysis", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "retry", taskId: parentId, sceneVersionId: scene.id }) });
        const data = await readJsonResponse(response, locale === "en" ? "Unable to quote this shot." : "暂时无法获取此镜头的重试费用。");
        if (!data || typeof data.id !== "string" || !Number.isSafeInteger(data.credits) || data.credits < 0) throw new Error(locale === "en" ? "Incomplete retry quote." : "重试报价不完整，尚未提交分析。");
        setRetryQuote({ ...data, sceneVersionId: scene.id, projectId: bundle.project.id });
        return;
      }
      setRetryConfirmationPending(true);
      const response = await fetchWithSessionRefresh(`/api/commercial/tasks/${retryQuote.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.id || !data?.state) {
        if (data?.code === "QUOTE_EXPIRED") setRetryQuote(null);
        if (["QUOTE_EXPIRED", "INSUFFICIENT_COMMERCIAL_BALANCE"].includes(data?.code)) setRetryConfirmationPending(false);
        throw new Error(data?.code === "INSUFFICIENT_COMMERCIAL_BALANCE" ? (locale === "en" ? "Not enough credits." : "可用积分不足。") : (locale === "en" ? "Confirmation is uncertain. Retry this same quote." : "提交状态尚未确认，请用当前报价再次确认，避免重复提交。"));
      }
      retriedScene.current = scene.id;
      setRetryConfirmationPending(false);
      setAnalysisTaskId(data.id); setRetryQuote(null);
      setAnalysisProgress({ phase: "analysis", percent: 60, label: locale === "en" ? "Retrying shot" : "正在重试镜头", detail: `${locale === "en" ? "Shot" : "镜头"} ${scene.sceneIndex}` });
    } catch (error) { setError(error instanceof Error ? error.message : "Retry failed"); }
    finally { retryBusy.current = false; setRetryingSceneId(""); }
  }

  async function copySceneAnalysis(scene: SceneVersion) {
    const text = sceneDrafts[scene.id] ?? buildRecreationPrompt(scene);
    await navigator.clipboard.writeText(text);
    setCopiedSceneVersionId(scene.id);
    window.setTimeout(() => setCopiedSceneVersionId((current) => (current === scene.id ? "" : current)), 1600);
  }
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-5 px-4 py-4 lg:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-4xl font-semibold tracking-tight">{locale === "en" ? "Video analysis" : "视频分析"}</h1>
        </div>
        <LiveCreditBalanceLink status={creditStatus} locale={locale} />
      </div>
      <p className="max-w-5xl text-lg leading-relaxed text-muted-foreground">{locale === "en" ? "Capture the subjects, action, camera movement and lighting of your reference in detailed recreation prompts." : "提取原视频的画面、人物、动作、运镜与光影细节，整合为可直接用于生成的复刻提示词。"}</p>
      {Boolean(bundle?.project.metadata?.retentionExpiredAt) && <p role="status" className="text-sm text-muted-foreground">{locale === "en" ? "This project's media and analysis prompts expired after 7 days and have been cleared. Generated videos remain in generation history, subject to provider link availability." : "此项目的素材和分析提示词已满 7 天，内容已清理。生成视频仍可在生成历史中查看，链接有效期由服务商决定。"}</p>}

      <div className="grid gap-4 xl:h-[calc(100vh-8rem)] xl:min-h-[680px] xl:grid-cols-[0.68fr_1.32fr]">
        <section className="rounded-2xl border border-border bg-card p-4 shadow-sm xl:min-h-0 xl:overflow-y-auto">
          <div
            className={cn(
              "rounded-lg border border-border bg-muted/30 p-3 transition-colors",
              mediaInputMode === "upload" && "border-dashed",
              mediaInputMode === "upload" && isDraggingUpload && "border-primary/70 bg-primary/5",
            )}
            onDragOver={(event) => {
              event.preventDefault();
              setIsDraggingUpload(true);
            }}
            onDragEnter={(event) => {
              event.preventDefault();
              setIsDraggingUpload(true);
            }}
            onDragLeave={() => setIsDraggingUpload(false)}
            onDrop={handleDrop}
          >
            <input ref={fileInputRef} type="file" accept="video/*,image/*" className="sr-only" onChange={(event) => event.target.files?.[0] && void handleFile(event.target.files[0])} />
            <div className="mb-3 grid grid-cols-2 rounded-lg border border-border bg-background p-1" role="tablist" aria-label={locale === "en" ? "Media source" : "素材来源"}>
              <button
                type="button"
                role="tab"
                aria-selected={mediaInputMode === "upload"}
                onClick={() => { setMediaInputMode("upload"); setError(""); }}
                className={cn("flex h-9 items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors", mediaInputMode === "upload" ? "bg-foreground text-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                <FileUp className="h-4 w-4" />
                {locale === "en" ? "Upload file" : "上传文件"}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mediaInputMode === "link"}
                onClick={() => { setMediaInputMode("link"); setError(""); }}
                className={cn("flex h-9 items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors", mediaInputMode === "link" ? "bg-foreground text-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                <Link2 className="h-4 w-4" />
                {locale === "en" ? "Paste link" : "粘贴链接"}
              </button>
            </div>

            {mediaInputMode === "upload" ? (
              <>
                {preview ? (
                  <div className="relative mb-3">
                    {mediaType === "image" ? (
                      <img src={preview} alt={ui.preview} className="max-h-56 w-full rounded-lg object-contain" />
                    ) : (
                      <video src={preview} muted playsInline controls className="max-h-56 w-full rounded-lg bg-black object-contain" />
                    )}
                    <button
                      type="button"
                      aria-label={ui.removeMedia}
                      onClick={clearSelectedMedia}
                      disabled={loading}
                      className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full border border-border bg-background/95 text-muted-foreground shadow-sm backdrop-blur transition-colors hover:bg-destructive hover:text-destructive-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : null}
                <button type="button" onClick={() => fileInputRef.current?.click()} className="flex min-h-24 w-full flex-col items-center justify-center gap-2 rounded-lg bg-background text-center hover:bg-accent">
                  <FileUp className="h-6 w-6 text-muted-foreground" />
                  <span className="font-semibold">{preview ? (locale === "en" ? "Replace file" : "更换文件") : (locale === "en" ? "Choose a video or image" : "选择视频或图片")}</span>
                </button>
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{mediaType === "image" ? (locale === "en" ? "Image analysis supports files up to 8MB." : "图片分析文件最大 8MB。") : (locale === "en" ? "Video files up to 100MB, with no duration limit." : "视频文件最大 100MB，不限制时长。")}</p>
                {mediaType !== "image" && <>
                  <fieldset className="mt-3" disabled={loading || analysisQuoteLocked || Boolean(commercialSource) || Boolean(analysisTaskId)}>
                    <legend className="mb-2 text-sm font-medium">{locale === "en" ? "Analysis mode" : "分析方式"}</legend>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex min-h-9 items-center gap-2 text-sm"><input type="radio" name="upload-analysis-mode" value="whole" checked={uploadAnalysisMode === "whole"} onChange={() => setUploadAnalysisMode("whole")} className="h-4 w-4 accent-primary" />{locale === "en" ? "Whole video" : "整段分析"}</label>
                      <label className={cn("flex min-h-9 items-center gap-2 text-sm", !canSplitUpload && "text-muted-foreground")}><input type="radio" name="upload-analysis-mode" value="split" checked={uploadAnalysisMode === "split"} disabled={!canSplitUpload} onChange={() => setUploadAnalysisMode("split")} className="h-4 w-4 accent-primary" />{locale === "en" ? "Split shots" : "拆镜分析"}</label>
                    </div>
                  </fieldset>
                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{uploadAnalysisMode === "split" ? (locale === "en" ? "Splitting uses platform credits. Choose shots to analyze after splitting." : "拆镜使用平台积分，拆分后可选择要分析的镜头。") : (locale === "en" ? "A complete single-shot clip is recommended. Analyzing a long video with multiple shots as a whole may reduce accuracy." : "建议上传完整单镜头片段；将一分钟等多镜头长视频整段分析，可能影响准确性。")}{!canSplitUpload && (locale === "en" ? " Shot splitting requires purchased platform credits; your own Key can be used for whole-video analysis." : " 拆镜需购买平台积分；配置自己的 Key 可直接整段分析。")}</p>
                </>}
              </>
            ) : (
              <div className="rounded-lg bg-background p-3">
                <label htmlFor="workflow-video-link" className="text-sm font-semibold">{locale === "en" ? "Video link" : "视频链接"}</label>
                <div className="relative mt-2">
                  <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <input
                    id="workflow-video-link"
                    type="text"
                    value={sourceUrl}
                    onChange={(event) => { setSourceUrl(event.target.value); linkImportRequestRef.current = null; setError(""); }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && linkedPlatform && !loading) void startBreakdown();
                    }}
                    placeholder={locale === "en" ? "Paste a video URL or share text" : "粘贴视频网址或完整分享文本"}
                    disabled={loading}
                    className="h-11 w-full rounded-lg border border-border bg-background pl-10 pr-10 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:border-ring"
                  />
                  {sourceUrl ? (
                    <button type="button" onClick={() => { setSourceUrl(""); linkImportRequestRef.current = null; }} aria-label={locale === "en" ? "Clear link" : "清空链接"} className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
                      <X className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>
                <div className="mt-3 flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  {linkedPlatform ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground"><Check className="h-3.5 w-3.5 text-emerald-600" />{linkedPlatformLabels[linkedPlatform]}</span>
                  ) : sourceUrl.trim() ? (
                    <span className="text-destructive">{locale === "en" ? "Paste a supported public video link." : "请粘贴受支持平台的公开视频链接。"}</span>
                  ) : null}
                  <span className="text-muted-foreground">{locale === "en" ? "TikTok · Douyin · Bilibili" : "抖音 · TikTok · 哔哩哔哩"}</span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{locale === "en" ? `${creditStatus?.linkImports?.remaining ?? 0} video link imports remaining. Only successful imports count; failures use no credits or import allowance. Analysis is quoted separately.` : `剩余 ${creditStatus?.linkImports?.remaining ?? 0} 次视频链接导入。解析并保存成功才计次，失败不扣积分、不消耗次数；分析另行报价。`}</p>
              </div>
            )}
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <ModelSelector
              label={ui.analysisModel}
              value={usesFreeTrialModel ? FREE_TRIAL_ANALYSIS_MODEL_ID : analysisModelValue}
              models={visibleAnalysisModels}
              emptyLabel={analysisCatalog.loading
                ? (locale === "zh" ? "正在加载可用模型…" : "Loading available models…")
                : (locale === "zh" ? "暂无可用模型" : "No models available")}
              onChange={setAnalysisModelValue}
              disabled={analysisModelsUnavailable || usesFreeTrialModel || loading || analysisQuoteLocked || Boolean(commercialSource) || Boolean(analysisTaskId)}
            />
            <LanguageSelector
              value={analysisOutputLanguage}
              onChange={setAnalysisOutputLanguage}
            />
          </div>

          {hiapiAnalysis && analysisCatalog.error && <p role="alert" className="mt-3 text-sm text-destructive">{analysisCatalog.error} <button type="button" className="underline" onClick={analysisCatalog.reload}>{locale === "zh" ? "重试加载模型" : "Retry loading models"}</button></p>}
          <div data-testid="analysis-action-row" className={cn("mt-4 grid items-stretch gap-2", showAnalysisPayer ? "grid-cols-[minmax(0,1fr)_7rem] sm:grid-cols-[minmax(0,1fr)_8rem]" : "grid-cols-1")}>
          <button
            type="button"
            onClick={() => void startBreakdown()}
            disabled={analysisModelsUnavailable || loading || Boolean(commercialSource) || Boolean(analysisTaskId) || Boolean(retryingSceneId) || retryConfirmationPending || (mediaInputMode === "upload" ? !file : !linkedPlatform)}
            className="flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-lg bg-[#D97757] px-2 py-1 text-sm font-semibold leading-tight text-white transition-colors hover:bg-[#C96848] disabled:cursor-not-allowed disabled:opacity-70"
          >
            {loading ? <Spinner size="sm" /> : <WandSparkles className="h-5 w-5 shrink-0" />}
            {loading ? (locale === "en" ? "Preparing..." : "正在处理...") : mediaInputMode === "link" ? (locale === "en" ? "Import video · counts on success" : "导入视频 · 成功计次") : mediaType === "image" ? (locale === "en" ? "Analyze image" : "分析图片") : (locale === "en" ? "Analyze video" : "分析视频")}
          </button>
          {showAnalysisPayer && <select aria-label={locale === "en" ? "Payment source" : "费用来源"} title={locale === "en" ? "Payment source" : "费用来源"} value={analysisPayer} disabled={loading || analysisQuoteLocked || Boolean(analysisTaskId)} onChange={event => changeAnalysisPayer(event.target.value === "byok" ? "byok" : "platform")} className="min-h-11 min-w-0 w-full rounded-lg border border-border bg-background px-2 text-sm disabled:opacity-50"><option value="platform">{locale === "en" ? "Credits" : "平台积分"}</option><option value="byok">{ownKeyPaymentLabel(creditStatus?.byokProvider, locale)}</option></select>}
          </div>

          {progress ? <p className="mt-3 text-sm text-muted-foreground">{progress}</p> : null}
          {error ? <p role="alert" className="mt-3 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p> : null}

          <div className="mt-6 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-semibold">{ui.projects}</h2>
              {projectsLoading ? <Spinner size="sm" /> : <button type="button" onClick={() => void loadProjects({ force: true })} aria-label={locale === "en" ? "Refresh projects" : "刷新项目列表"} title={locale === "en" ? "Refresh projects" : "刷新项目列表"} className="flex h-8 w-8 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"><RefreshCw size={16} /></button>}
            </div>
            {projectsError && <p role="alert" className="mt-2 text-sm text-destructive">{projectsError}</p>}
            <div className="mt-3 grid gap-2">
              {projects.map((project) => (
                <div key={project.id} className={cn("group flex items-center justify-between rounded-xl border px-3 py-2 text-sm hover:border-primary/50", bundle?.project.id === project.id ? "border-primary bg-primary/10" : "border-border bg-background")}>
                  <button type="button" disabled={Boolean(retryingSceneId || analysisTaskId) || retryConfirmationPending} onClick={() => void loadProject(project.id)} className="min-w-0 flex-1 text-left">
                    <span className="block truncate font-medium">{project.title}</span>
                    <span className="text-xs text-muted-foreground">{localizedStatus(project.status, locale)}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={ui.deleteProject}
                    disabled={Boolean(retryingSceneId || analysisTaskId) || retryConfirmationPending}
                    onClick={() => {
                      if (!confirm(ui.confirmDelete)) return;
                      void (async () => {
                        try {
                          await handleDeleteProject(project.id);
                          if (bundle?.project.id === project.id) setBundle(null);
                          await loadProjects({ force: true });
                        } catch (err) {
                          setError(err instanceof Error ? err.message : "Failed to delete project");
                        }
                      })();
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
              {!projects.length && !projectsLoading && !projectsError ? <p className="text-sm text-muted-foreground">{ui.noProjects}</p> : null}
            </div>
          </div>
        </section>

        <div className="relative min-h-0">
          <section className="rounded-2xl border border-border bg-card p-4 shadow-sm xl:flex xl:h-full xl:min-h-0 xl:flex-col xl:overflow-hidden">
          <div className="space-y-5 xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:pr-2">
          {imageQuoteSource && <ImageAnalysisQuotePanel key={imageQuoteSource.projectId} source={imageQuoteSource} onClose={() => { setImageQuoteSource(null); setAnalysisQuoteLocked(false); }} onConfirmed={id => { setAnalysisTaskId(id); setImageQuoteSource(null); setAnalysisQuoteLocked(false); void loadCreditStatus(); }} />}
          {commercialSource && <AnalysisQuotePanel key={commercialSource.projectId} source={commercialSource} onPartial={(result) => setBundle(result as Bundle)} onLockChange={setAnalysisQuoteLocked} onClose={() => { setCommercialSource(null); setAnalysisQuoteLocked(false); setProgress(""); }} onComplete={(result, notice) => { setError(notice || ""); setBundle(result as Bundle); setCommercialSource(null); setAnalysisQuoteLocked(false); setProgress(""); void loadCreditStatus(); void loadProjects({ force: true }); }} />}
          {!commercialSource && loading && analysisProgress && bundle && <AnalysisProgressPanel progress={analysisProgress} automaticSplit={mediaInputMode === "link" || uploadAnalysisMode === "split"} mediaType={mediaType} />}
          {!commercialSource && !bundle ? (
            loading && analysisProgress ? (
              <AnalysisProgressPanel progress={analysisProgress} automaticSplit={mediaInputMode === "link" || uploadAnalysisMode === "split"} mediaType={mediaType} />
            ) : (
              <div className="flex min-h-[520px] flex-col items-center justify-center text-center">
                <Play className="mb-4 h-10 w-10 text-muted-foreground" />
                <p className="font-medium">{ui.emptyTitle}</p>
                <p className="text-sm text-muted-foreground">{ui.emptyHint}</p>
              </div>
            )
          ) : bundle ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-xl font-semibold">{bundle.project.title}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">{ui.activeVersion}：{localizedVersionLabel(bundle.activeVersion, locale)} · {bundle.scenes.length} {ui.scene}{locale === "en" && bundle.scenes.length !== 1 ? "s" : ""}</p>
                </div>

              </div>

              <VideoOverview key={`${bundle.project.id}:${bundle.activeVersion?.id}`} overview={bundle.activeVersion?.overview || {}} scenes={bundle.sceneVersions} image={projectMediaType === "image"}
                script={bundle.activeVersion && projectMediaType !== "image" ? {
                  projectId: bundle.project.id, versionId: bundle.activeVersion.id,
                  commercialEnabled: Boolean(creditStatus?.commercial?.enabled), remainingRewrites: creditStatus?.commercial?.rewrites ?? 0,
                  hasUserApiKey: Boolean(creditStatus?.hasUserApiKey), onDirtyChange: dirty => { scriptDirtyRef.current = dirty; },
                } : undefined} />

              <div className="grid gap-4">
                {bundle.sceneVersions.map((latestSceneVersion) => {
                  const sceneVersions = getSceneVersionHistory(bundle, latestSceneVersion);
                  const latestSceneVersionIndex = Math.max(0, sceneVersions.findIndex((version) => version.id === latestSceneVersion.id));
                  const requestedSceneVersionIndex = selectedSceneVersionIndexes[latestSceneVersion.originalSceneId] ?? latestSceneVersionIndex;
                  const sceneVersionIndex = clampIndex(requestedSceneVersionIndex, sceneVersions.length);
                  const sceneVersion = sceneVersions[sceneVersionIndex] || latestSceneVersion;
                  const scene = bundle.scenes.find((item) => item.id === sceneVersion.originalSceneId);
                  const needsReview = scene?.status === "failed" || sceneVersion.metadata?.analysisProvider === "fallback";
                  return (
                    <article key={latestSceneVersion.originalSceneId} className="rounded-xl border border-border bg-background p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-semibold">{ui.scene} {String(sceneVersion.sceneIndex).padStart(2, "0")}</h3>
                            <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", needsReview ? "bg-amber-500/15 text-amber-700" : "bg-emerald-500/15 text-emerald-700")}>{sceneStatusLabel(locale, scene, sceneVersion)}</span>
                          </div>
                          {projectMediaType === "video" ? (
                            <p className="mt-1 text-sm text-muted-foreground">{formatTime(scene?.startTime || 0)} - {formatTime(scene?.endTime || sceneVersion.duration)} · {sceneVersion.duration.toFixed(1)}{ui.seconds}</p>
                          ) : null}
                          {scene?.error ? <p className="mt-1 max-w-3xl text-xs text-amber-700">{analysisFailureMessage(sceneVersion.metadata?.failureCode, locale) || scene.error}</p> : null}
                          {needsReview && !sceneVersion.generationPrompt.trim() && <p role="status" className="mt-2 max-w-3xl text-sm text-amber-700">
                            {locale === "en"
                              ? (sceneVersion.metadata?.analysisResultAttempts === 2 ? "No usable prompt after one automatic retry. Other successful shots are preserved; you can retry this shot later." : "This shot did not produce a usable prompt. Other successful shots are preserved; you can retry this shot later.")
                              : (sceneVersion.metadata?.analysisResultAttempts === 2 ? "本镜头自动补试一次后仍未获得有效提示词。其他成功镜头已保留，可稍后重试本镜头。" : "本镜头尚未获得有效提示词。其他成功镜头已保留，可稍后重试本镜头。")}
                          </p>}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {needsReview && bundle.project.metadata?.analysisTaskKind === "analysis" && <Button size="sm" variant="outline" disabled={Boolean(commercialSource || analysisTaskId || loading || retryingSceneId || !bundle.project.metadata?.analysisTaskId || (retryConfirmationPending && retryQuote?.sceneVersionId !== sceneVersion.id))} onClick={() => void retryFailedScene(sceneVersion)}>
                            <RefreshCw className={cn("mr-2 h-4 w-4", retryingSceneId === sceneVersion.id && "animate-spin")} />
                            {retryingSceneId === sceneVersion.id ? (locale === "en" ? "Submitting…" : "处理中…") : retryQuote?.sceneVersionId === sceneVersion.id && retryQuote.projectId === bundle.project.id ? (locale === "en" ? `Confirm retry · ${retryQuote.credits} credits` : `确认重试 · ${retryQuote.credits} 积分`) : (locale === "en" ? "Retry" : "重试")}
                          </Button>}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              const promptDraft = sceneDrafts[sceneVersion.id] ?? buildRecreationPrompt(sceneVersion);
                              const hiddenReferenceImageUrl = shouldAttachHiddenReferenceImage(sceneVersion, promptDraft)
                                ? scene?.keyframeUrls?.[0]
                                : undefined;
                              onSendToGenerate({
                                prompt: promptDraft,
                                projectId: bundle.project.id,
                                sceneId: sceneVersion.originalSceneId,
                                versionId: sceneVersion.projectVersionId,
                                duration: projectMediaType === "image" ? undefined : sceneVersion.duration,
                                modelId: undefined,
                                hiddenReferenceImageUrl,
                              });
                            }}
                          >
                            <Video className="mr-2 h-4 w-4" />{ui.recreate}
                          </Button>
                          {projectMediaType === "video" && scene?.clipUrl && <ShotDownloadButton zh={locale !== "en"} sceneIndex={scene.sceneIndex} url={`/api/workflow/projects/${bundle.project.id}/shots/${scene.id}/download`} />}
                        </div>
                      </div>

                      {projectMediaType === "image" && scene?.keyframeUrls?.[0] ? (
                        <img src={scene.keyframeUrls[0]} alt="Analyzed" className="mt-3 max-h-64 w-full rounded-xl object-contain" />
                      ) : projectMediaType === "video" ? (
                        <AnalyzedShotPreview scene={scene} references={bundle.referenceVideos} zh={locale !== "en"} />
                      ) : null}

                      <div className="mt-4 grid gap-3 lg:grid-cols-[1.2fr_0.8fr]">
                        <div>
                          <div className="flex h-8 items-center">
                            <label htmlFor={`recreation-prompt-${sceneVersion.id}`} className="text-sm font-semibold">{ui.prompt}</label>
                          </div>
                          <Textarea
                            id={`recreation-prompt-${sceneVersion.id}`}
                            value={sceneDrafts[sceneVersion.id] ?? buildRecreationPrompt(sceneVersion)}
                            onChange={(event) => updateSceneDraft(sceneVersion, event.target.value)}
                            className="mt-2 min-h-72 rounded-lg text-sm leading-7"
                          />
                        </div>
                        <div className="flex flex-col">
                          <div className="flex h-8 items-center justify-between gap-3">
                            <label className="text-sm font-semibold">{ui.rewrite}</label>
                            <select
                              value={analysisOutputLanguage}
                              onChange={(event) => setAnalysisOutputLanguage(event.target.value === "en" ? "en" : "zh")}
                              className="h-8 rounded-lg border border-border bg-background px-2 text-xs font-medium outline-none focus:border-ring"
                              aria-label={ui.rewriteLanguage}
                            >
                              <option value="zh">{ui.chinese}</option>
                              <option value="en">{ui.english}</option>
                            </select>
                          </div>
                          {creditStatus?.commercial?.enabled && (
                            <div className="order-last mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <select aria-label={locale === "en" ? "Rewrite payment source" : "改写费用来源"} value={rewritePayer} onChange={(event) => setRewritePayer(event.target.value === "byok" ? "byok" : "included")} disabled={Boolean(rewritingSceneId)} className="h-8 max-w-full rounded-lg border border-border bg-background px-2">
                                <option value="included">{locale === "en" ? "Included rewrites" : "套餐改写额度"} · {creditStatus.commercial.rewrites ?? 0}</option>
                                <option value="byok" disabled={!creditStatus.hasUserApiKey}>{locale === "en" ? "Own API key" : "自带 API Key"}</option>
                              </select>
                              <span>{rewritePayer === "included" ? (locale === "en" ? "1 rewrite · No extra credits" : "消耗 1 次 · 不另扣积分") : (locale === "en" ? "Billed to your provider account" : "费用由你的供应商账户承担")}</span>
                            </div>
                          )}
                          <div className="relative mt-2">
                            <Textarea
                              value={rewriteDrafts[sceneVersion.id] || ""}
                              onChange={(event) => setRewriteDrafts((drafts) => ({ ...drafts, [sceneVersion.id]: event.target.value }))}
                              placeholder={ui.rewritePlaceholder}
                              className="min-h-40 rounded-xl pb-14 pr-14"
                            />
                            <button
                              type="button"
                              aria-label={ui.rewriteAction}
                              onClick={() => void rewriteScene(sceneVersion)}
                              disabled={!rewriteDrafts[sceneVersion.id]?.trim() || Boolean(rewritingSceneId) || Boolean(creditStatus?.commercial?.enabled && rewritePayer === "included" && !creditStatus.commercial.rewrites)}
                              className="absolute bottom-3 right-3 flex h-9 w-9 items-center justify-center rounded-full bg-[#D97757] text-white shadow-sm transition-colors hover:bg-[#C96848] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {rewritingSceneId === sceneVersion.id ? <Spinner size="sm" /> : <WandSparkles className="h-4 w-4" />}
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="mt-4">
                        <div className="flex items-center justify-between gap-3">
                          <span className="whitespace-nowrap text-xs text-muted-foreground">{ui.versions}</span>
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            <button
                              type="button"
                              aria-label={copy.copy}
                              title={copiedSceneVersionId === sceneVersion.id ? copy.copied : copy.copy}
                              onClick={() => void copySceneAnalysis(sceneVersion)}
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-background transition-colors hover:bg-accent"
                            >
                              {copiedSceneVersionId === sceneVersion.id ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                            </button>
                            <button
                              type="button"
                              aria-label={copy.previousVersion}
                              disabled={sceneVersionIndex <= 0}
                              onClick={() => setSelectedSceneVersionIndexes((indexes) => ({ ...indexes, [latestSceneVersion.originalSceneId]: sceneVersionIndex - 1 }))}
                              className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-background transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <ChevronLeft className="h-4 w-4" />
                            </button>
                            <span className="min-w-14 text-center">{sceneVersionIndex + 1} / {sceneVersions.length}</span>
                            <button
                              type="button"
                              aria-label={copy.nextVersion}
                              disabled={sceneVersionIndex >= sceneVersions.length - 1}
                              onClick={() => setSelectedSceneVersionIndexes((indexes) => ({ ...indexes, [latestSceneVersion.originalSceneId]: sceneVersionIndex + 1 }))}
                              className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-background transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <ChevronRight className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ) : null}
          </div>
          </section>
        </div>
      </div>
    </div>
  );
}


function getSceneVersionHistory(bundle: Bundle, sceneVersion: SceneVersion) {
  const versionNumberById = new Map(bundle.versions.map((version) => [version.id, version.versionNumber]));
  return bundle.allSceneVersions
    .filter((version) => version.originalSceneId === sceneVersion.originalSceneId)
    .sort((a, b) => {
      const versionA = versionNumberById.get(a.projectVersionId) ?? 0;
      const versionB = versionNumberById.get(b.projectVersionId) ?? 0;
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return versionA - versionB || timeA - timeB || a.id.localeCompare(b.id);
    });
}

function clampIndex(index: number, length: number) {
  if (length <= 0) return 0;
  return Math.min(Math.max(0, index), length - 1);
}


function LanguageSelector({
  value,
  onChange,
}: {
  value: "zh" | "en";
  onChange: (language: "zh" | "en") => void;
}) {
  const ui = workspaceCopyFor(useLocale());
  return (
    <label className="grid gap-2 text-sm font-medium">
      {ui.outputLanguage}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value === "en" ? "en" : "zh")}
        className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
      >
        <option value="zh">{ui.chinese}</option>
        <option value="en">{ui.english}</option>
      </select>
    </label>
  );
}
function ModelSelector({
  label,
  value,
  models,
  emptyLabel,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  models: ModelOption[];
  emptyLabel: string;
  onChange: (modelId: string) => void;
  disabled?: boolean;
}) {
  const ui = workspaceCopyFor(useLocale());
  return (
    <label className="grid gap-2 text-sm font-medium">
      {label}
      <select
        value={models.length ? value : ""}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
      >
        {!models.length && <option value="">{emptyLabel}</option>}
        {models.map((model) => (
          <option key={model.id} value={model.id}>
            {model.displayName}{model.experimental ? ` · ${ui.experimental}` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}
