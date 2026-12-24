"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArchiveRestore,
  ArrowUp,
  Bot,
  Check,
  ChevronRight,
  Clock,
  Cpu,
  Database,
  Eye,
  EyeOff,
  FileCode2,
  FilePlus2,
  Folder,
  FolderPlus,
  HardDrive,
  KeyRound,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Send,
  Settings,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";
import {
  DeploymentSummary,
  FileItem,
  LogLine,
  POOL_LIMITS,
  ServerType,
} from "@/lib/types";

const RUNTIME_OPTIONS: Record<ServerType, string[]> = {
  app: ["Node.js 22", "Python 3", "Go", "PHP", "Custom"],
  database: ["SQLite", "PostgreSQL 16", "Redis 7"],
  service: ["Static Site", "Lavalink v4", "Custom Service"],
};

export default function DashboardPage() {
  const { t, lang } = useLanguage();
  const isAr = lang === "ar";

  const [deployments, setDeployments] = useState<DeploymentSummary[]>([]);
  const [runtimeInfo, setRuntimeInfo] = useState<{
    serverless: boolean;
    hasPython: boolean;
    platform: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState<
    "console" | "files" | "env" | "backups" | "settings"
  >("console");

  // Live logs
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [cmdInput, setCmdInput] = useState("");
  const [cmdMode, setCmdMode] = useState<"shell" | "stdin">("shell");
  const [cmdBusy, setCmdBusy] = useState(false);
  const consoleEndRef = useRef<HTMLDivElement | null>(null);

  // Power busy
  const [powerBusy, setPowerBusy] = useState(false);

  // File manager state
  const [currentPath, setCurrentPath] = useState("");
  const [files, setFiles] = useState<FileItem[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [editingFile, setEditingFile] = useState<{ path: string; content: string } | null>(null);
  const [fileSaving, setFileSaving] = useState(false);
  const [fileSaved, setFileSaved] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [newItemMode, setNewItemMode] = useState<"file" | "folder" | null>(null);
  const [newItemName, setNewItemName] = useState("");
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const uploadFolderInputRef = useRef<HTMLInputElement | null>(null);

  // Env vars
  const [newEnvKey, setNewEnvKey] = useState("");
  const [newEnvVal, setNewEnvVal] = useState("");
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  // Settings
  const [settingsName, setSettingsName] = useState("");
  const [settingsCmd, setSettingsCmd] = useState("");
  const [settingsRam, setSettingsRam] = useState(512);
  const [settingsCpu, setSettingsCpu] = useState(50);
  const [settingsSaved, setSettingsSaved] = useState(false);

  // Backups
  const [backupBusy, setBackupBusy] = useState(false);

  // Create modal
  const [showCreate, setShowCreate] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createType, setCreateType] = useState<ServerType>("app");
  const [createRuntime, setCreateRuntime] = useState(RUNTIME_OPTIONS.app[0]);
  const [createStartup, setCreateStartup] = useState("node index.js");
  const [createRam, setCreateRam] = useState(512);
  const [createCpu, setCreateCpu] = useState(50);
  const [creating, setCreating] = useState(false);

  const fetchDeployments = useCallback(async () => {
    try {
      const res = await fetch("/api/deployments", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "API error");
      setDeployments(data.deployments || []);
      if (data.runtimeInfo) setRuntimeInfo(data.runtimeInfo);
      setApiError(null);
      setSelectedId((prev) => {
        if (prev && data.deployments.some((d: DeploymentSummary) => d.id === prev)) {
          return prev;
        }
        return data.deployments[0]?.id ?? "";
      });
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Failed to connect to runtime engine");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDeployments();
  }, [fetchDeployments]);

  const selected = useMemo(
    () => deployments.find((d) => d.id === selectedId) ?? deployments[0] ?? null,
    [deployments, selectedId]
  );

  useEffect(() => {
    if (!selected) return;
    setSettingsName(selected.name);
    setSettingsCmd(selected.startupCmd);
    setSettingsRam(selected.ramMB);
    setSettingsCpu(selected.cpuPercent);
    setCurrentPath("");
    setEditingFile(null);
  }, [selected?.id]);

  // Poll live logs + deployment status every 1.5s
  useEffect(() => {
    if (!selectedId) return;
    let active = true;

    const poll = async () => {
      try {
        const res = await fetch(`/api/deployments/${selectedId}/logs`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!active) return;
        setLogs(data.logs || []);
        if (data.deployment) {
          setDeployments((prev) =>
            prev.map((d) => (d.id === data.deployment.id ? data.deployment : d))
          );
        }
      } catch {
        // ignore transient poll errors
      }
    };

    poll();
    const timer = setInterval(poll, 1500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [selectedId]);

  useEffect(() => {
    if (activeTab === "console") {
      consoleEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs.length, activeTab]);

  // Load files for real directory
  const fetchFiles = useCallback(
    async (subPath = currentPath) => {
      if (!selectedId) return;
      setFilesLoading(true);
      try {
        const res = await fetch(
          `/api/deployments/${selectedId}/files?path=${encodeURIComponent(subPath)}`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (res.ok) {
          setFiles(data.files || []);
        }
      } finally {
        setFilesLoading(false);
      }
    },
    [selectedId, currentPath]
  );

  useEffect(() => {
    if (activeTab === "files" && selectedId) {
      fetchFiles(currentPath);
    }
  }, [activeTab, selectedId, currentPath, fetchFiles]);

  // Pool totals
  const poolUsed = useMemo(() => {
    return deployments.reduce(
      (acc, d) => ({
        ramMB: acc.ramMB + d.ramMB,
        cpuPercent: acc.cpuPercent + d.cpuPercent,
        storageGB: acc.storageGB + d.storageGB,
      }),
      { ramMB: 0, cpuPercent: 0, storageGB: 0 }
    );
  }, [deployments]);

  const filteredDeployments = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return deployments;
    return deployments.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        d.runtime.toLowerCase().includes(q) ||
        d.type.toLowerCase().includes(q)
    );
  }, [deployments, search]);

  const handlePower = async (action: "start" | "stop" | "restart") => {
    if (!selected || powerBusy) return;
    setPowerBusy(true);
    try {
      const res = await fetch(`/api/deployments/${selected.id}/power`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (res.ok && data.deployment) {
        setDeployments((prev) =>
          prev.map((d) => (d.id === data.deployment.id ? data.deployment : d))
        );
      }
    } finally {
      setPowerBusy(false);
    }
  };

  const handleClearLogs = async () => {
    if (!selected) return;
    await fetch(`/api/deployments/${selected.id}/logs`, { method: "DELETE" });
    setLogs([]);
  };

  const handleCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !cmdInput.trim() || cmdBusy) return;
    const command = cmdInput.trim();
    setCmdInput("");
    setCmdBusy(true);
    try {
      await fetch(`/api/deployments/${selected.id}/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: cmdMode, command }),
      });
    } finally {
      setCmdBusy(false);
    }
  };

  const handleOpenFile = async (item: FileItem) => {
    if (!selected) return;
    if (item.isDir) {
      setCurrentPath(item.path);
      setEditingFile(null);
      return;
    }
    const res = await fetch(
      `/api/deployments/${selected.id}/files?file=${encodeURIComponent(item.path)}`,
      { cache: "no-store" }
    );
    const data = await res.json();
    if (res.ok && data.file) {
      setEditingFile({ path: data.file.path, content: data.file.content });
    } else {
      alert(data.error || "Cannot open file");
    }
  };

  const handleSaveFile = async () => {
    if (!selected || !editingFile) return;
    setFileSaving(true);
    try {
      const res = await fetch(`/api/deployments/${selected.id}/files`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "write",
          path: editingFile.path,
          content: editingFile.content,
        }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        setFileSaved(true);
        setTimeout(() => setFileSaved(false), 1600);
        fetchFiles(currentPath);
        if (data.envImported > 0) {
          fetchDeployments();
        }
      }
    } finally {
      setFileSaving(false);
    }
  };

  const uploadBatch = async (
    items: Array<{ file: File; relPath: string }>,
    skippedCount = 0
  ) => {
    if (!selected || items.length === 0) return;
    setUploading(true);
    setUploadStatus(
      isAr
        ? `جاري رفع 0 / ${items.length} ملف...`
        : `Uploading 0 / ${items.length} files...`
    );

    // Group into batches <= 10 files and <= 2.5 MB (safe for Vercel 4.5 MB limit)
    const MAX_BATCH_FILES = 10;
    const MAX_BATCH_BYTES = 2.5 * 1024 * 1024;
    const batches: Array<Array<{ file: File; relPath: string }>> = [];
    let currentBatch: Array<{ file: File; relPath: string }> = [];
    let currentBytes = 0;

    for (const item of items) {
      if (
        currentBatch.length > 0 &&
        (currentBatch.length >= MAX_BATCH_FILES ||
          currentBytes + item.file.size > MAX_BATCH_BYTES)
      ) {
        batches.push(currentBatch);
        currentBatch = [];
        currentBytes = 0;
      }
      currentBatch.push(item);
      currentBytes += item.file.size;
    }
    if (currentBatch.length > 0) batches.push(currentBatch);

    let uploadedTotal = 0;
    let envImportedTotal = 0;

    try {
      for (const slice of batches) {
        const form = new FormData();
        form.append("path", currentPath);
        for (const item of slice) {
          form.append("files", item.file);
          form.append("relPaths", item.relPath);
        }
        const res = await fetch(`/api/deployments/${selected.id}/files`, {
          method: "POST",
          body: form,
        });
        if (!res.ok) {
          const rawText = await res.text().catch(() => "");
          let errMsg = `HTTP ${res.status}`;
          try {
            const parsed = JSON.parse(rawText);
            if (parsed.error) errMsg = parsed.error;
          } catch {
            if (res.status === 413) {
              errMsg = isAr
                ? "حجم الملف أكبر من الحد المسموح على Vercel (4.5 MB للطلب)."
                : "File exceeds Vercel 4.5 MB request body limit.";
            } else if (rawText) {
              errMsg = rawText.slice(0, 120);
            }
          }
          throw new Error(errMsg);
        }
        const data = await res.json().catch(() => ({}));
        if (typeof data.envImported === "number") {
          envImportedTotal += data.envImported;
        }
        uploadedTotal += slice.length;
        setUploadStatus(
          isAr
            ? `جاري رفع ${uploadedTotal} / ${items.length} ملف...`
            : `Uploading ${uploadedTotal} / ${items.length} files...`
        );
      }

      const skipNote =
        skippedCount > 0
          ? isAr
            ? ` (تم تجاهل ${skippedCount} ملف من المجلدات المؤقتة)`
            : ` (skipped ${skippedCount} ignored files)`
          : "";
      const envNote =
        envImportedTotal > 0
          ? isAr
            ? ` • تم استيراد ${envImportedTotal} متغير من .env تلقائياً!`
            : ` • Auto-imported ${envImportedTotal} var(s) from .env!`
          : "";
      setUploadStatus(
        isAr
          ? `تم رفع ${uploadedTotal} ملف بنجاح!${envNote}${skipNote}`
          : `Uploaded ${uploadedTotal} files successfully!${envNote}${skipNote}`
      );
      await fetchFiles(currentPath);
      await fetchDeployments();
      setTimeout(() => setUploadStatus(null), 6000);
    } catch (err) {
      setUploadStatus(
        err instanceof Error
          ? err.message
          : isAr
          ? "حدث خطأ أثناء رفع الملفات"
          : "Error uploading files"
      );
    } finally {
      setUploading(false);
    }
  };

  const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!selected || !e.target.files?.length) return;
    const items = Array.from(e.target.files).map((f) => ({
      file: f,
      relPath: f.name,
    }));
    e.target.value = "";
    await uploadBatch(items);
  };

  const handleUploadFolder = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!selected || !e.target.files?.length) return;
    const IGNORED_DIRS = new Set([
      "node_modules",
      ".git",
      "__pycache__",
      ".venv",
      "venv",
      ".next",
      ".cache",
    ]);

    const rawFiles = Array.from(e.target.files);
    e.target.value = "";

    const items: Array<{ file: File; relPath: string }> = [];
    let skipped = 0;

    for (const file of rawFiles) {
      const webkitPath = (
        file as File & { webkitRelativePath?: string }
      ).webkitRelativePath;
      const parts = (webkitPath || file.name).replace(/\\/g, "/").split("/");
      // Strip the outer selected folder name so contents land directly in target dir
      const relativeParts = parts.length > 1 ? parts.slice(1) : parts;
      if (relativeParts.some((seg) => IGNORED_DIRS.has(seg))) {
        skipped++;
        continue;
      }
      const relPath = relativeParts.join("/") || file.name;
      items.push({ file, relPath });
    }

    if (items.length === 0) {
      setUploadStatus(
        isAr
          ? "المجلد فارغ أو يحتوي فقط على مجلدات مستبعدة (node_modules/.git)."
          : "Folder is empty or only contains ignored directories."
      );
      setTimeout(() => setUploadStatus(null), 4000);
      return;
    }

    await uploadBatch(items, skipped);
  };

  const handleCreateFileOrFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !newItemMode || !newItemName.trim()) return;
    const rel = currentPath ? `${currentPath}/${newItemName.trim()}` : newItemName.trim();
    const res = await fetch(`/api/deployments/${selected.id}/files`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: newItemMode === "folder" ? "mkdir" : "write",
        path: rel,
        content: "",
      }),
    });
    if (res.ok) {
      setNewItemName("");
      setNewItemMode(null);
      await fetchFiles(currentPath);
    }
  };

  const handleDeleteFile = async (relPath: string) => {
    if (!selected) return;
    const res = await fetch(
      `/api/deployments/${selected.id}/files?path=${encodeURIComponent(relPath)}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      if (editingFile?.path === relPath) setEditingFile(null);
      fetchFiles(currentPath);
    }
  };

  const goParentDir = () => {
    if (!currentPath) return;
    const parts = currentPath.split("/");
    parts.pop();
    setCurrentPath(parts.join("/"));
    setEditingFile(null);
  };

  const handleAddEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    const k = newEnvKey.trim().toUpperCase();
    if (!k) return;
    const nextEnv = [
      ...selected.env,
      { id: `env-${Date.now()}`, key: k, value: newEnvVal },
    ];
    const res = await fetch(`/api/deployments/${selected.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: nextEnv }),
    });
    const data = await res.json();
    if (res.ok && data.deployment) {
      setDeployments((prev) =>
        prev.map((d) => (d.id === data.deployment.id ? data.deployment : d))
      );
      setNewEnvKey("");
      setNewEnvVal("");
    }
  };

  const handleDeleteEnv = async (envId: string) => {
    if (!selected) return;
    const nextEnv = selected.env.filter((v) => v.id !== envId);
    const res = await fetch(`/api/deployments/${selected.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: nextEnv }),
    });
    const data = await res.json();
    if (res.ok && data.deployment) {
      setDeployments((prev) =>
        prev.map((d) => (d.id === data.deployment.id ? data.deployment : d))
      );
    }
  };

  const handleCreateBackup = async () => {
    if (!selected || backupBusy) return;
    setBackupBusy(true);
    try {
      const res = await fetch(`/api/deployments/${selected.id}/backups`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create" }),
      });
      if (res.ok) await fetchDeployments();
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreBackup = async (backupId: string) => {
    if (!selected) return;
    const res = await fetch(`/api/deployments/${selected.id}/backups`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "restore", backupId }),
    });
    if (res.ok) {
      await fetchDeployments();
      setActiveTab("console");
    }
  };

  const handleDeleteBackup = async (backupId: string) => {
    if (!selected) return;
    const res = await fetch(
      `/api/deployments/${selected.id}/backups?backupId=${encodeURIComponent(backupId)}`,
      { method: "DELETE" }
    );
    if (res.ok) await fetchDeployments();
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    const res = await fetch(`/api/deployments/${selected.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: settingsName.trim() || selected.name,
        startupCmd: settingsCmd.trim() || selected.startupCmd,
        ramMB: settingsRam,
        cpuPercent: settingsCpu,
      }),
    });
    const data = await res.json();
    if (res.ok && data.deployment) {
      setDeployments((prev) =>
        prev.map((d) => (d.id === data.deployment.id ? data.deployment : d))
      );
      setSettingsSaved(true);
      setTimeout(() => setSettingsSaved(false), 1600);
    }
  };

  const handleDeleteDeployment = async () => {
    if (!selected) return;
    const res = await fetch(`/api/deployments/${selected.id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setSelectedId("");
      await fetchDeployments();
    }
  };

  const handleCreateDeployment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createName.trim() || creating) return;
    setCreating(true);
    try {
      const res = await fetch("/api/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: createName.trim(),
          type: createType,
          runtime: createRuntime,
          startupCmd: createStartup.trim() || undefined,
          ramMB: createRam,
          cpuPercent: createCpu,
        }),
      });
      const data = await res.json();
      if (res.ok && data.deployment) {
        await fetchDeployments();
        setSelectedId(data.deployment.id);
        setActiveTab("console");
        setCreateName("");
        setShowCreate(false);
      }
    } finally {
      setCreating(false);
    }
  };

  const typeIcon = (type: ServerType) => {
    if (type === "database") return <Database className="h-4 w-4 text-purple-400" />;
    if (type === "service") return <Layers className="h-4 w-4 text-cyan-400" />;
    return <Bot className="h-4 w-4 text-blue-400" />;
  };

  const statusBadge = (status: DeploymentSummary["status"]) => {
    if (status === "online") {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-400">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
          {t.dashboard.status.online}
        </span>
      );
    }
    if (status === "restarting") {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
          <RotateCw className="h-3 w-3 animate-spin" />
          {t.dashboard.status.restarting}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-rose-400">
        <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
        {t.dashboard.status.offline}
      </span>
    );
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 space-y-6">
      {/* Live Runtime / Serverless Banner */}
      {runtimeInfo?.serverless ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs sm:text-sm text-amber-100">
          <div className="flex items-start gap-3">
            <Zap className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
            <span>
              {isAr
                ? "أنت الآن على Vercel (بيئة Serverless بدون Python وبدون تخزين دائم). لتشغيل بوتات Python/Node.js حقيقية 24/7 مع حفظ دائم، انشر هذا المشروع على Render أو Railway أو VPS باستخدام ملف Dockerfile الجاهز!"
                : "You are running on Vercel Serverless (no Python, ephemeral /tmp storage). For real 24/7 Python/Node.js bots with persistent storage, deploy this repo on Render, Railway, or a VPS using the included Dockerfile."}
            </span>
          </div>
          <a
            href="https://render.com/deploy?repo=https://github.com/manomomo2021/NovaHost"
            target="_blank"
            rel="noreferrer"
            className="shrink-0 rounded-lg bg-amber-500/20 border border-amber-400/40 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/30 text-center"
          >
            {isAr ? "تشغيل على Render (Docker)" : "Deploy on Render"}
          </a>
        </div>
      ) : (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs sm:text-sm text-emerald-200">
          <Zap className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
          <span>
            {isAr
              ? `محرك التشغيل الحقيقي نشط! (${runtimeInfo?.hasPython ? "Python + Node.js متوفران" : "Node.js متوفر"}) — كل عملية نشر، ملف، أمر Shell، متغير .env، ونسخة احتياطية يتم تنفيذها وحفظها فعلياً على السيرفر.`
              : `Live Runtime Engine Active! (${runtimeInfo?.hasPython ? "Python + Node.js ready" : "Node.js ready"}) — Every deployment, file, Shell command, .env variable, and backup executes for real on the host server.`}
          </span>
        </div>
      )}

      {apiError && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {apiError}
        </div>
      )}

      {/* Header row */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold text-white sm:text-3xl">
            {t.dashboard.title}
          </h1>
          <p className="text-sm text-slate-400 mt-0.5">
            {isAr
              ? "إدارة وتشغيل بوتاتك الحقيقية، الملفات، السجلات الحية، وأوامر الـ Shell."
              : "Run and manage real bots, files, live logs, and shell commands."}
          </p>
        </div>

        <button
          onClick={() => setShowCreate(true)}
          className="btn-primary inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold text-white"
        >
          <Plus className="h-4 w-4" />
          <span>{t.dashboard.newDeploy}</span>
        </button>
      </div>

      {/* Resource Pool Summary */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <PoolCard
          icon={<Cpu className="h-4 w-4 text-cyan-400" />}
          label={t.dashboard.ram}
          value={`${poolUsed.ramMB} / ${POOL_LIMITS.ramMB} MB`}
          pct={(poolUsed.ramMB / POOL_LIMITS.ramMB) * 100}
          barClass="from-blue-500 to-cyan-400"
        />
        <PoolCard
          icon={<Activity className="h-4 w-4 text-purple-400" />}
          label={t.dashboard.cpu}
          value={`${poolUsed.cpuPercent}% / ${POOL_LIMITS.cpuPercent}%`}
          pct={(poolUsed.cpuPercent / POOL_LIMITS.cpuPercent) * 100}
          barClass="from-purple-500 to-pink-500"
        />
        <PoolCard
          icon={<HardDrive className="h-4 w-4 text-blue-400" />}
          label={t.dashboard.storage}
          value={`${poolUsed.storageGB} / ${POOL_LIMITS.storageGB} GB`}
          pct={(poolUsed.storageGB / POOL_LIMITS.storageGB) * 100}
          barClass="from-indigo-500 to-blue-400"
        />
        <PoolCard
          icon={<Layers className="h-4 w-4 text-emerald-400" />}
          label={t.dashboard.slots}
          value={`${deployments.length} / ${POOL_LIMITS.slots}`}
          pct={(deployments.length / POOL_LIMITS.slots) * 100}
          barClass="from-emerald-500 to-teal-400"
        />
      </div>

      {/* Main Split View */}
      {loading ? (
        <div className="glass-card flex items-center justify-center rounded-2xl p-16 text-slate-400 gap-3">
          <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
          <span>{isAr ? "جاري تحميل التطبيقات..." : "Loading deployments..."}</span>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Sidebar: Deployments List */}
          <aside className="lg:col-span-4 space-y-3">
            <div className="glass-card rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-white">
                  {t.dashboard.serversTitle}
                </h2>
                <button
                  onClick={fetchDeployments}
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  title="Refresh"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="relative">
                <Search className="absolute top-1/2 -translate-y-1/2 start-3 h-4 w-4 text-slate-500" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t.dashboard.searchPlaceholder}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950/70 py-2 ps-9 pe-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500/50 focus:outline-none"
                />
              </div>

              <div className="space-y-2 max-h-[540px] overflow-y-auto pe-1">
                {filteredDeployments.map((d) => {
                  const isActive = selected?.id === d.id;
                  return (
                    <button
                      key={d.id}
                      onClick={() => setSelectedId(d.id)}
                      className={`w-full rounded-xl border p-3.5 text-start transition-all ${
                        isActive
                          ? "border-blue-500/60 bg-blue-500/10 shadow-lg shadow-blue-500/10"
                          : "border-slate-800/80 bg-slate-900/50 hover:border-slate-700 hover:bg-slate-900"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-950 border border-slate-800">
                            {typeIcon(d.type)}
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-bold text-white">
                              {d.name}
                            </div>
                            <div className="font-mono text-[11px] text-slate-400">
                              {d.runtime} {d.pid ? `• PID ${d.pid}` : ""}
                            </div>
                          </div>
                        </div>
                        {statusBadge(d.status)}
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-2 font-mono text-[10px] text-slate-400">
                        <div>
                          Disk: <span className="text-slate-200">{d.storageUsedLabel}</span>
                        </div>
                        <div className="text-end">
                          Files: <span className="text-slate-200">{d.fileCount}</span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>

          {/* Main Detail Panel */}
          <section className="lg:col-span-8">
            {selected ? (
              <div className="glass-card rounded-2xl overflow-hidden">
                {/* Header */}
                <div className="border-b border-slate-800/80 p-5 space-y-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-900">
                        {typeIcon(selected.type)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="truncate text-lg font-extrabold text-white">
                            {selected.name}
                          </h2>
                          {statusBadge(selected.status)}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-400 font-mono" dir="ltr">
                          <span>{selected.runtime}</span>
                          <span>• PID: {selected.pid ?? "—"}</span>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" /> {selected.uptime}
                          </span>
                          <span>• Disk: {selected.storageUsedLabel}</span>
                        </div>
                      </div>
                    </div>

                    {/* Real Power Controls */}
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handlePower("start")}
                        disabled={selected.status === "online" || powerBusy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/30 px-3 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-40 transition-colors"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">{t.dashboard.actions.start}</span>
                      </button>
                      <button
                        onClick={() => handlePower("restart")}
                        disabled={powerBusy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/15 border border-amber-500/30 px-3 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/25 disabled:opacity-40 transition-colors"
                      >
                        <RotateCw className={`h-3.5 w-3.5 ${powerBusy ? "animate-spin" : ""}`} />
                        <span className="hidden sm:inline">{t.dashboard.actions.restart}</span>
                      </button>
                      <button
                        onClick={() => handlePower("stop")}
                        disabled={selected.status === "offline" || powerBusy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/25 disabled:opacity-40 transition-colors"
                      >
                        <Square className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">{t.dashboard.actions.stop}</span>
                      </button>
                    </div>
                  </div>

                  {/* Tabs */}
                  <div className="flex items-center gap-1.5 overflow-x-auto pt-1">
                    {[
                      { id: "console", label: t.dashboard.tabs.console, icon: Terminal },
                      { id: "files", label: t.dashboard.tabs.files, icon: FileCode2 },
                      { id: "env", label: t.dashboard.tabs.env, icon: KeyRound },
                      { id: "backups", label: t.dashboard.tabs.backups, icon: ArchiveRestore },
                      { id: "settings", label: t.dashboard.tabs.settings, icon: Settings },
                    ].map((tab) => {
                      const Icon = tab.icon;
                      const active = activeTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          onClick={() => setActiveTab(tab.id as typeof activeTab)}
                          className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                            active
                              ? "bg-blue-600/20 text-cyan-300 border border-blue-500/40"
                              : "text-slate-400 hover:bg-slate-800/70 hover:text-white border border-transparent"
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          <span>{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Tab Content */}
                <div className="p-5">
                  {/* REAL CONSOLE TAB */}
                  {activeTab === "console" && (
                    <div className="space-y-3" dir="ltr">
                      <div className="flex items-center justify-between text-xs text-slate-400">
                        <span className="font-mono">$ {selected.startupCmd}</span>
                        <button
                          onClick={handleClearLogs}
                          className="rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px] hover:text-white"
                        >
                          {t.dashboard.actions.clear}
                        </button>
                      </div>

                      <div className="h-[360px] overflow-y-auto rounded-xl border border-slate-800 bg-[#04070e] p-4 font-mono text-xs space-y-1">
                        {logs.length === 0 ? (
                          <div className="text-slate-500">
                            No logs yet. Click <span className="text-emerald-400 font-semibold">Start</span> to run the real process or execute a <span className="text-cyan-400 font-semibold">Shell</span> command below.
                          </div>
                        ) : (
                          logs.map((line) => (
                            <div key={line.id} className="leading-relaxed break-all whitespace-pre-wrap">
                              <span className="text-slate-600">[{line.time}]</span>{" "}
                              <span
                                className={
                                  line.level === "READY"
                                    ? "font-bold text-emerald-400"
                                    : line.level === "WARN"
                                    ? "font-bold text-amber-400"
                                    : line.level === "ERROR" || line.level === "STDERR"
                                    ? "font-bold text-rose-400"
                                    : line.level === "CMD"
                                    ? "font-bold text-purple-400"
                                    : line.level === "STDOUT"
                                    ? "text-cyan-400"
                                    : "text-blue-400"
                                }
                              >
                                [{line.level}]
                              </span>{" "}
                              <span className="text-slate-200">{line.message}</span>
                            </div>
                          ))
                        )}
                        <div ref={consoleEndRef} />
                      </div>

                      {/* Real Shell / App Input Bar */}
                      <form onSubmit={handleCommand} className="flex flex-col sm:flex-row gap-2">
                        <div className="inline-flex shrink-0 rounded-xl border border-slate-800 bg-slate-950 p-1 text-xs">
                          <button
                            type="button"
                            onClick={() => setCmdMode("shell")}
                            className={`rounded-lg px-3 py-1.5 font-semibold transition-colors ${
                              cmdMode === "shell"
                                ? "bg-blue-600 text-white"
                                : "text-slate-400 hover:text-white"
                            }`}
                          >
                            Shell
                          </button>
                          <button
                            type="button"
                            onClick={() => setCmdMode("stdin")}
                            className={`rounded-lg px-3 py-1.5 font-semibold transition-colors ${
                              cmdMode === "stdin"
                                ? "bg-purple-600 text-white"
                                : "text-slate-400 hover:text-white"
                            }`}
                          >
                            {isAr ? "مدخل التطبيق" : "App Input"}
                          </button>
                        </div>

                        <input
                          type="text"
                          value={cmdInput}
                          onChange={(e) => setCmdInput(e.target.value)}
                          placeholder={
                            cmdMode === "shell"
                              ? "pip install -r requirements.txt  |  npm install  |  dir"
                              : "Send input to running process stdin..."
                          }
                          className="flex-1 rounded-xl border border-slate-800 bg-slate-950/90 px-4 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-blue-500/50 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={cmdBusy}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          <Send className="h-3.5 w-3.5" />
                          <span>{isAr ? "تشغيل" : "Run"}</span>
                        </button>
                      </form>
                    </div>
                  )}

                  {/* REAL FILE MANAGER TAB */}
                  {activeTab === "files" && (
                    <div className="space-y-4" dir="ltr">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-mono text-slate-300 bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5">
                          <button
                            onClick={() => {
                              setCurrentPath("");
                              setEditingFile(null);
                            }}
                            className="hover:text-cyan-300"
                          >
                            /
                          </button>
                          {currentPath
                            .split("/")
                            .filter(Boolean)
                            .map((part, idx, arr) => {
                              const full = arr.slice(0, idx + 1).join("/");
                              return (
                                <React.Fragment key={full}>
                                  <ChevronRight className="h-3 w-3 text-slate-600" />
                                  <button
                                    onClick={() => {
                                      setCurrentPath(full);
                                      setEditingFile(null);
                                    }}
                                    className="hover:text-cyan-300"
                                  >
                                    {part}
                                  </button>
                                </React.Fragment>
                              );
                            })}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            onClick={() => {
                              setNewItemMode("file");
                              setNewItemName("");
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-blue-500/40"
                          >
                            <FilePlus2 className="h-3.5 w-3.5 text-cyan-400" />
                            <span>{isAr ? "ملف جديد" : "New File"}</span>
                          </button>
                          <button
                            onClick={() => {
                              setNewItemMode("folder");
                              setNewItemName("");
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-blue-500/40"
                          >
                            <FolderPlus className="h-3.5 w-3.5 text-amber-400" />
                            <span>{isAr ? "مجلد جديد" : "New Folder"}</span>
                          </button>
                          <button
                            onClick={() => uploadFolderInputRef.current?.click()}
                            disabled={uploading}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/40 bg-purple-600/20 px-3 py-1.5 text-xs font-semibold text-purple-200 hover:bg-purple-600/30 disabled:opacity-50"
                          >
                            <Folder className="h-3.5 w-3.5 text-purple-300" />
                            <span>{isAr ? "رفع مجلد مشروع" : "Upload Folder"}</span>
                          </button>
                          <button
                            onClick={() => uploadInputRef.current?.click()}
                            disabled={uploading}
                            className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold text-white"
                          >
                            <Upload className="h-3.5 w-3.5" />
                            <span>{uploading ? "..." : isAr ? "رفع ملفات" : "Upload Files"}</span>
                          </button>
                          <input
                            ref={uploadInputRef}
                            type="file"
                            multiple
                            onChange={handleUploadFiles}
                            className="hidden"
                          />
                          <input
                            ref={(el) => {
                              uploadFolderInputRef.current = el;
                              if (el) {
                                el.setAttribute("webkitdirectory", "");
                                el.setAttribute("directory", "");
                              }
                            }}
                            type="file"
                            multiple
                            onChange={handleUploadFolder}
                            className="hidden"
                          />
                        </div>
                      </div>

                      {uploadStatus && (
                        <div className="rounded-lg border border-blue-500/30 bg-blue-500/10 px-3.5 py-2 text-xs text-blue-200 flex items-center justify-between gap-2">
                          <span>{uploadStatus}</span>
                          {!uploading && (
                            <button
                              onClick={() => setUploadStatus(null)}
                              className="text-slate-400 hover:text-white"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      )}

                      {newItemMode && (
                        <form onSubmit={handleCreateFileOrFolder} className="flex gap-2">
                          <input
                            type="text"
                            autoFocus
                            value={newItemName}
                            onChange={(e) => setNewItemName(e.target.value)}
                            placeholder={
                              newItemMode === "folder" ? "folder-name" : "bot.py or index.js"
                            }
                            className="flex-1 rounded-lg border border-blue-500/40 bg-slate-950 px-3 py-1.5 font-mono text-xs text-white focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white"
                          >
                            Create
                          </button>
                          <button
                            type="button"
                            onClick={() => setNewItemMode(null)}
                            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
                          >
                            Cancel
                          </button>
                        </form>
                      )}

                      {editingFile ? (
                        <div className="space-y-3">
                          <div className="flex items-center justify-between text-xs font-mono">
                            <span className="text-cyan-300 font-bold">{editingFile.path}</span>
                            <button
                              onClick={() => setEditingFile(null)}
                              className="text-slate-400 hover:text-white"
                            >
                              ← Back to files
                            </button>
                          </div>
                          <textarea
                            value={editingFile.content}
                            onChange={(e) =>
                              setEditingFile({ ...editingFile, content: e.target.value })
                            }
                            rows={14}
                            className="w-full rounded-xl border border-slate-800 bg-[#04070e] p-4 font-mono text-xs text-slate-100 leading-relaxed focus:border-blue-500/50 focus:outline-none"
                          />
                          <div className="flex justify-end">
                            <button
                              onClick={handleSaveFile}
                              disabled={fileSaving}
                              className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold text-white"
                            >
                              {fileSaved ? (
                                <Check className="h-3.5 w-3.5" />
                              ) : (
                                <Save className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {fileSaved ? t.dashboard.actions.saved : t.dashboard.actions.save}
                              </span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/40">
                          <table className="w-full text-xs">
                            <thead className="border-b border-slate-800/80 bg-slate-900/70 text-slate-400">
                              <tr>
                                <th className="px-4 py-2.5 text-left font-semibold">Name</th>
                                <th className="px-4 py-2.5 text-left font-semibold w-28">Size</th>
                                <th className="px-4 py-2.5 text-left font-semibold w-40 hidden sm:table-cell">Modified</th>
                                <th className="px-4 py-2.5 text-right font-semibold w-16"></th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60 font-mono">
                              {currentPath && (
                                <tr className="hover:bg-slate-900/60">
                                  <td colSpan={4} className="px-4 py-2">
                                    <button
                                      onClick={goParentDir}
                                      className="inline-flex items-center gap-2 text-slate-300 hover:text-cyan-300"
                                    >
                                      <ArrowUp className="h-3.5 w-3.5" />
                                      <span>..</span>
                                    </button>
                                  </td>
                                </tr>
                              )}

                              {filesLoading ? (
                                <tr>
                                  <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                                    Loading files...
                                  </td>
                                </tr>
                              ) : files.length === 0 ? (
                                <tr>
                                  <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                                    Folder is empty. Upload files or create a new file.
                                  </td>
                                </tr>
                              ) : (
                                files.map((item) => (
                                  <tr key={item.path} className="hover:bg-slate-900/50">
                                    <td className="px-4 py-2.5">
                                      <button
                                        onClick={() => handleOpenFile(item)}
                                        className="flex items-center gap-2 text-slate-200 hover:text-cyan-300 text-left"
                                      >
                                        {item.isDir ? (
                                          <Folder className="h-4 w-4 text-amber-400 shrink-0" />
                                        ) : (
                                          <FileCode2 className="h-4 w-4 text-blue-400 shrink-0" />
                                        )}
                                        <span className="truncate">{item.name}</span>
                                      </button>
                                    </td>
                                    <td className="px-4 py-2.5 text-slate-400">{item.sizeLabel}</td>
                                    <td className="px-4 py-2.5 text-slate-500 hidden sm:table-cell">
                                      {new Date(item.modifiedAt).toLocaleString()}
                                    </td>
                                    <td className="px-4 py-2.5 text-right">
                                      <button
                                        onClick={() => handleDeleteFile(item.path)}
                                        className="p-1 text-rose-400/70 hover:text-rose-400"
                                        title="Delete"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                    </td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {/* REAL ENV TAB */}
                  {activeTab === "env" && (
                    <div className="space-y-4">
                      <p className="text-xs text-slate-400">
                        {isAr
                          ? "يتم حفظ المتغيرات مباشرة داخل ملف .env وتُمرَّر للبوت تلقائياً عند التشغيل."
                          : "Saved straight to the real .env file and injected into the process on startup."}
                      </p>

                      <form onSubmit={handleAddEnv} className="grid grid-cols-1 gap-2 sm:grid-cols-12" dir="ltr">
                        <input
                          type="text"
                          value={newEnvKey}
                          onChange={(e) => setNewEnvKey(e.target.value)}
                          placeholder="TELEGRAM_TOKEN"
                          className="sm:col-span-4 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-blue-500/50 focus:outline-none"
                        />
                        <input
                          type="text"
                          value={newEnvVal}
                          onChange={(e) => setNewEnvVal(e.target.value)}
                          placeholder="value"
                          className="sm:col-span-5 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-blue-500/50 focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="sm:col-span-3 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white hover:bg-blue-500"
                        >
                          + {t.dashboard.actions.addVar}
                        </button>
                      </form>

                      <div className="divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-slate-950/40">
                        {selected.env.map((v) => {
                          const shown = revealedIds[v.id];
                          return (
                            <div
                              key={v.id}
                              dir="ltr"
                              className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 font-mono text-xs"
                            >
                              <span className="font-bold text-cyan-300">{v.key}</span>
                              <div className="flex items-center gap-2">
                                <span className="rounded bg-slate-900 px-2.5 py-1 text-slate-300 max-w-[260px] truncate">
                                  {shown ? v.value || "(empty)" : "••••••••••••"}
                                </span>
                                <button
                                  onClick={() =>
                                    setRevealedIds((p) => ({ ...p, [v.id]: !p[v.id] }))
                                  }
                                  className="p-1.5 text-slate-400 hover:text-white"
                                >
                                  {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                                </button>
                                <button
                                  onClick={() => handleDeleteEnv(v.id)}
                                  className="p-1.5 text-rose-400/80 hover:text-rose-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                        {selected.env.length === 0 && (
                          <div className="p-6 text-center text-xs text-slate-500">
                            {isAr ? "لا توجد متغيرات بيئة." : "No environment variables."}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* REAL BACKUPS TAB */}
                  {activeTab === "backups" && (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <p className="text-xs text-slate-400">
                          {isAr
                            ? "نسخ حقيقية من مجلد التطبيق تُحفظ على القرص ويمكن استعادتها بنقرة واحدة."
                            : "Real disk snapshots stored under .novahost-data/backups."}
                        </p>
                        <button
                          onClick={handleCreateBackup}
                          disabled={backupBusy}
                          className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold text-white"
                        >
                          {backupBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" />
                          )}
                          <span>{t.dashboard.actions.createBackup}</span>
                        </button>
                      </div>

                      <div className="space-y-2.5">
                        {selected.backups.map((b) => (
                          <div
                            key={b.id}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/50 px-4 py-3"
                          >
                            <div>
                              <div className="font-mono text-sm font-bold text-white">
                                {b.name}
                              </div>
                              <div className="font-mono text-[11px] text-slate-400">
                                {b.createdAt} • {b.sizeLabel}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => handleRestoreBackup(b.id)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
                              >
                                <ArchiveRestore className="h-3.5 w-3.5" />
                                <span>{t.dashboard.actions.restore}</span>
                              </button>
                              <button
                                onClick={() => handleDeleteBackup(b.id)}
                                className="rounded-lg border border-rose-500/20 p-1.5 text-rose-400 hover:bg-rose-500/15"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                        {selected.backups.length === 0 && (
                          <div className="rounded-xl border border-dashed border-slate-800 py-10 text-center text-xs text-slate-500">
                            {isAr ? "لا توجد نسخ احتياطية بعد." : "No backups created yet."}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* REAL SETTINGS TAB */}
                  {activeTab === "settings" && (
                    <form onSubmit={handleSaveSettings} className="space-y-5">
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-slate-300">
                            {isAr ? "اسم التطبيق" : "Deployment Name"}
                          </label>
                          <input
                            type="text"
                            value={settingsName}
                            onChange={(e) => setSettingsName(e.target.value)}
                            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-blue-500/50 focus:outline-none"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-slate-300">
                            {isAr ? "أمر التشغيل الحقيقي (Startup Command)" : "Startup Command"}
                          </label>
                          <input
                            type="text"
                            dir="ltr"
                            value={settingsCmd}
                            onChange={(e) => setSettingsCmd(e.target.value)}
                            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-white focus:border-blue-500/50 focus:outline-none"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-2">
                          <div className="flex justify-between text-xs font-mono">
                            <span className="text-slate-400">RAM</span>
                            <span className="text-cyan-300 font-bold">{settingsRam} MB</span>
                          </div>
                          <input
                            type="range"
                            min={256}
                            max={2048}
                            step={256}
                            value={settingsRam}
                            onChange={(e) => setSettingsRam(Number(e.target.value))}
                            className="w-full accent-blue-500"
                          />
                        </div>

                        <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-2">
                          <div className="flex justify-between text-xs font-mono">
                            <span className="text-slate-400">CPU</span>
                            <span className="text-purple-300 font-bold">{settingsCpu}% vCPU</span>
                          </div>
                          <input
                            type="range"
                            min={25}
                            max={150}
                            step={25}
                            value={settingsCpu}
                            onChange={(e) => setSettingsCpu(Number(e.target.value))}
                            className="w-full accent-purple-500"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-5">
                        <button
                          type="button"
                          onClick={handleDeleteDeployment}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-bold text-rose-300 hover:bg-rose-500/20"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>{t.dashboard.actions.delete}</span>
                        </button>

                        <button
                          type="submit"
                          className="btn-primary inline-flex items-center gap-1.5 rounded-xl px-5 py-2.5 text-xs font-bold text-white"
                        >
                          {settingsSaved ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
                          <span>{settingsSaved ? t.dashboard.actions.saved : t.dashboard.actions.save}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </div>
            ) : (
              <div className="glass-card flex flex-col items-center justify-center rounded-2xl p-12 text-center space-y-4">
                <Bot className="h-12 w-12 text-slate-600" />
                <p className="text-slate-400 text-sm">
                  {isAr
                    ? "لا يوجد تطبيقات حالياً. اضغط «نشر جديد» للبدء."
                    : "No deployments yet. Click New Deployment to launch one."}
                </p>
                <button
                  onClick={() => setShowCreate(true)}
                  className="btn-primary rounded-xl px-5 py-2.5 text-sm font-bold text-white"
                >
                  + {t.dashboard.newDeploy}
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Create Deployment Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="glass-card w-full max-w-lg rounded-2xl p-6 space-y-5 border border-slate-700">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-white">
                {t.dashboard.newDeploy}
              </h3>
              <button
                onClick={() => setShowCreate(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCreateDeployment} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-300">
                  {isAr ? "اسم المشروع" : "Project Name"}
                </label>
                <input
                  type="text"
                  required
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder="pricing-team"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-blue-500/50 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                {(["app", "database", "service"] as ServerType[]).map((tp) => (
                  <button
                    key={tp}
                    type="button"
                    onClick={() => {
                      setCreateType(tp);
                      const rt = RUNTIME_OPTIONS[tp][0];
                      setCreateRuntime(rt);
                      setCreateStartup(rt.toLowerCase().includes("python") ? "python main.py" : "node index.js");
                    }}
                    className={`rounded-xl border py-2.5 text-xs font-bold transition-colors ${
                      createType === tp
                        ? "border-blue-500/60 bg-blue-500/20 text-white"
                        : "border-slate-800 bg-slate-950/60 text-slate-400 hover:text-white"
                    }`}
                  >
                    {tp === "app"
                      ? isAr
                        ? "بوت / تطبيق"
                        : "App / Bot"
                      : tp === "database"
                      ? isAr
                        ? "قاعدة بيانات"
                        : "Database"
                      : isAr
                      ? "خدمة"
                      : "Service"}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-300">
                    {isAr ? "بيئة التشغيل" : "Runtime"}
                  </label>
                  <select
                    value={createRuntime}
                    onChange={(e) => {
                      const rt = e.target.value;
                      setCreateRuntime(rt);
                      setCreateStartup(rt.toLowerCase().includes("python") ? "python main.py" : "node index.js");
                    }}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-blue-500/50 focus:outline-none"
                  >
                    {RUNTIME_OPTIONS[createType].map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-300">
                    {isAr ? "أمر التشغيل" : "Startup Command"}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={createStartup}
                    onChange={(e) => setCreateStartup(e.target.value)}
                    placeholder="python run_all.py"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-white focus:border-blue-500/50 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-1.5">
                  <div className="flex justify-between text-xs font-mono">
                    <span className="text-slate-400">RAM</span>
                    <span className="text-cyan-300">{createRam} MB</span>
                  </div>
                  <input
                    type="range"
                    min={256}
                    max={1024}
                    step={256}
                    value={createRam}
                    onChange={(e) => setCreateRam(Number(e.target.value))}
                    className="w-full accent-blue-500"
                  />
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-1.5">
                  <div className="flex justify-between text-xs font-mono">
                    <span className="text-slate-400">CPU</span>
                    <span className="text-purple-300">{createCpu}%</span>
                  </div>
                  <input
                    type="range"
                    min={25}
                    max={100}
                    step={25}
                    value={createCpu}
                    onChange={(e) => setCreateCpu(Number(e.target.value))}
                    className="w-full accent-purple-500"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-xl border border-slate-700 px-4 py-2.5 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                >
                  {t.dashboard.actions.cancel}
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="btn-primary rounded-xl px-5 py-2.5 text-xs font-bold text-white"
                >
                  {creating ? "..." : t.dashboard.actions.create}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function PoolCard({
  icon,
  label,
  value,
  pct,
  barClass,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  pct: number;
  barClass: string;
}) {
  const clamped = Math.min(100, Math.max(0, Math.round(pct)));
  return (
    <div className="glass-card rounded-2xl p-4 space-y-2.5">
      <div className="flex items-center justify-between text-xs text-slate-400">
        <span className="font-semibold">{label}</span>
        {icon}
      </div>
      <div className="font-mono text-sm font-bold text-white sm:text-base">
        {value}
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
        <div
          className={`h-full rounded-full bg-gradient-to-r ${barClass} transition-all duration-300`}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}
