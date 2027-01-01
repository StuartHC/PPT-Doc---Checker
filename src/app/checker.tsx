"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { fieldLabel, roleLabel, sourceLabel, t, type Lang } from "@/lib/i18n";
import { batchLooksLikeDate, formatDayMonthYear, parseDate, staffDate } from "@/lib/normalize";
import { renderMessage } from "@/lib/message";
import { livePageRows, markReadings } from "@/lib/compare";
import { chipDigitDiff } from "@/lib/master-record";
import { complianceNotice, rulesFor } from "@/lib/compliance";
import { canApprove, correctiveAction, findingStatus, statusLabel as findingStatusLabel } from "@/lib/finding-status";
import { RETENTION_DAYS } from "@/lib/limits";
import { emptyKeyDetails, keyDetailsError, readKeyDetails } from "@/lib/key-details";
import type { CheckResult, DocExtraction, DocRole, Finding, KeyDetails, PageRead } from "@/lib/types";

type CheckSummary = {
  id: string;
  title: string;
  destination: string;
  status: string;
  outcome: string | null;
  updated_at: string;
  created_by_name: string;
  route_504s?: number;
  travel_date?: string | null;
  origin?: string | null;
  approved_by?: string | null;
};

type DocumentInfo = {
  id: string;
  role: DocRole;
  filename: string;
  read_status: string;
  extraction_json: DocExtraction | null;
  error: string | null;
  page_count: number | null;
};

type PageInfo = {
  id: string;
  document_id: string;
  page_number: number;
  read_status: string;
  error: string | null;
  read_attempt: number;
  read_model: string | null;
  read_duration_ms: number | null;
  read_http_status: number | null;
  read_error_type: string | null;
  read_effort: string | null;
  read_fallback: string | null;
  read_prompt_tokens: number | null;
  read_completion_tokens: number | null;
  read_rotation?: number | null;
  read_started_ms?: number | null;
  pick_suggested?: boolean | null;
  read_seconds?: number | string | null;
  orient_done?: boolean | null;
  attempt_log?: { reason: string; durationMs: number; phase?: string; kind?: string; source?: string; at?: number }[] | null;
  first_json?: unknown;
  second_json?: unknown;
  third_json?: unknown;
  extraction_json: PageRead | null;
};

type Detail = {
  check: CheckSummary & { result_json: CheckResult | null; destination: string; key_details?: KeyDetails | null; read_other_papers?: boolean; master_record?: { confirmed: boolean; uncertain: string[]; fields: Record<string, { value: string | null; confidence: string; source: string; page?: number; pageId?: string }> } | null };
  documents: DocumentInfo[];
  pages: PageInfo[];
  audit?: { id: string; kind: string; field: string | null; previous_value: string | null; next_value: string | null; reason: string | null; actor_name: string; created_at: string }[];
};

const EARLIER: { role: DocRole; key: "passport" | "cvs" | "awb" | "permit" | "otherDoc"; required: boolean }[] = [
  { role: "passport", key: "passport", required: true },
  { role: "cvs", key: "cvs", required: true },
  { role: "awb", key: "awb", required: true },
  { role: "permit", key: "permit", required: true },
  { role: "other", key: "otherDoc", required: false },
];

export function Checker({ checkId }: { checkId?: string }) {
  const [lang, setLang] = useState<Lang>("en");
  const copy = t(lang);
  const [name, setName] = useState("");
  const [simulated, setSimulated] = useState(false);
  const [hosted, setHosted] = useState(false);
  const [readerReady, setReaderReady] = useState(true);
  const [checks, setChecks] = useState<CheckSummary[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [title, setTitle] = useState("");
  const [destination, setDestination] = useState("AE");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [stepChosen, setStepChosen] = useState(false);
  const [listLoaded, setListLoaded] = useState(false);
  const [canRetryRead, setCanRetryRead] = useState(false);
  const readLoop = useRef(false);
  const readAgain = useRef(false);
  const pendingRoute504 = useRef(0);
  const [pickedPages, setPickedPages] = useState<string[]>([]);
  const [changingPicks, setChangingPicks] = useState(false);
  const [details, setDetails] = useState<KeyDetails>(emptyKeyDetails());
  const [readOtherPapers, setReadOtherPapers] = useState(false);
  const [detailsLoaded, setDetailsLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [dark, setDark] = useState(false);
  const [formError, setFormError] = useState("");
  const [origin, setOrigin] = useState("");
  const [travelDate, setTravelDate] = useState("");
  const [listFilter, setListFilter] = useState<"all" | "attention" | "upcoming" | "done">("all");

  useEffect(() => {
    const saved = localStorage.getItem("ppt-lang");
    if (saved === "es" || saved === "en") setLang(saved);
    if (localStorage.getItem("ppt-dark") === "1") setDark(true);
    fetch("/api/me").then((res) => res.json()).then((data) => {
      setName(data.name ?? "");
      setSimulated(Boolean(data.simulated));
      setHosted(Boolean(data.hosted));
    }).catch(() => undefined);
    fetch("/api/status").then((res) => res.json()).then((data) => {
      setReaderReady(Boolean(data.configured));
      if (data.hosted) setHosted(true);
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!checkId) refreshList();
    else refreshDetail(checkId);
  }, [checkId, readerReady]);

  async function refreshList() {
    try {
      const res = await fetch("/api/checks");
      const data = await res.json();
      setChecks(data.checks ?? []);
    } finally {
      setListLoaded(true);
    }
  }

  async function refreshDetail(id: string) {
    const res = await fetch(`/api/checks/${id}`);
    if (!res.ok) {
      setError("Check not found.");
      return;
    }
    const data = await res.json() as Detail;
    setDetail(data);
    if (!detailsLoaded) {
      const saved = readKeyDetails(data.check.key_details) ?? emptyKeyDetails();
      setDetails(saved);
      setReadOtherPapers(data.check.read_other_papers === true);
      setDetailsLoaded(true);
    }
    const unfinished = data.pages.some((page) => ["pending", "preparing", "orienting", "reading", "second", "third"].includes(page.read_status))
      || data.documents.some((doc) => doc.read_status === "pending" || doc.read_status === "preparing");
    if (unfinished && readerReady && readKeyDetails(data.check.key_details) && !readLoop.current) void readAll(false);
    const passportIds = new Set(data.documents.filter((doc) => doc.role === "passport").map((doc) => doc.id));
    const passportPages = data.pages.filter((page) => passportIds.has(page.document_id));
    if (passportPages.length) {
      const ids = new Set(passportPages.map((page) => page.id));
      setPickedPages((current) => current.filter((id) => ids.has(id)));
    }
  }

  function toggleLang() {
    const next = lang === "en" ? "es" : "en";
    setLang(next);
    localStorage.setItem("ppt-lang", next);
  }

  async function createCheck(event: React.FormEvent) {
    event.preventDefault();
    setBusy(copy.create);
    setError("");
    const res = await fetch("/api/checks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, destination, origin, travelDate: staffDate(travelDate) || travelDate }),
    });
    const data = await res.json();
    setBusy("");
    if (!res.ok) {
      setError(data.error || "Could not start the check.");
      return;
    }
    window.location.href = `/checks/${data.check.id}`;
  }

  async function upload(role: DocRole, files: FileList | null, replace = false) {
    if (!checkId || !files?.length) return;
    setError("");
    const list = Array.from(files);
    const failures: string[] = [];
    for (let fileIndex = 0; fileIndex < list.length; fileIndex++) {
      const file = list[fileIndex];
      try {
        await uploadOne(checkId, role, file, replace && fileIndex === 0, (message) => setBusy(message));
      } catch (error) {
        const reason = error instanceof Error ? error.message : copy.uploadFailed;
        failures.push(`${file.name} ${reason}`);
      }
      await refreshDetail(checkId);
      await preparePages();
      if (readerReady) void readAll(false);
    }
    setBusy("");
    if (failures.length) setError(failures.join(" "));
    else {
      await preparePages();
      if (readerReady) await readAll(false);
    }
  }

  async function preparePages() {
    if (!checkId) return;
    let guard = 0;
    while (guard < 120) {
      guard += 1;
      setBusy(copy.preparing);
      const prepared = await fetch(`/api/checks/${checkId}/prepare`, { method: "POST" });
      const prep = await prepared.json().catch(() => ({}));
      if (prepared.status === 504 || prepared.status === 502) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        continue;
      }
      if (!prepared.ok) throw new Error(prep.error || copy.readStopped);
      if (!prep.done) {
        setBusy(`${copy.preparing} ${prep.filename ?? ""} · ${copy.page} ${prep.pageNumber ?? ""} / ${prep.pageCount ?? ""}`);
        await refreshDetail(checkId);
        continue;
      }
      break;
    }
    await refreshDetail(checkId);
    setBusy("");
  }

  async function uploadOne(
    id: string,
    role: DocRole,
    file: File,
    replace: boolean,
    onProgress: (message: string) => void,
  ) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = await sha256Hex(bytes);
    onProgress(`${copy.uploading} ${file.name}`);
    const start = await fetch(`/api/checks/${id}/uploads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        role,
        filename: file.name || "photo.jpg",
        mime: file.type || "application/octet-stream",
        byteSize: bytes.length,
        sha256,
        replace,
      }),
    });
    const started = await start.json().catch(() => ({}));
    if (start.status === 409 || started.duplicate) {
      throw new Error(copy.alreadySaved);
    }
    if (!start.ok) throw new Error(started.error || copy.uploadFailed);
    const chunkSize = Number(started.chunkSize);
    const chunkCount = Number(started.chunkCount);
    for (let index = 0; index < chunkCount; index++) {
      onProgress(`${copy.uploading} ${file.name}: ${index + 1}/${chunkCount}`);
      const chunk = bytes.subarray(index * chunkSize, Math.min(bytes.length, (index + 1) * chunkSize));
      const put = await fetch(`/api/checks/${id}/uploads/${started.sessionId}/chunks/${index}`, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: chunk,
      });
      const saved = await put.json().catch(() => ({}));
      if (!put.ok) throw new Error(saved.error || copy.uploadFailed);
    }
    const complete = await fetch(`/api/checks/${id}/uploads/${started.sessionId}/complete`, { method: "POST" });
    const finished = await complete.json().catch(() => ({}));
    if (complete.status === 409 || finished.duplicate) throw new Error(copy.alreadySaved);
    if (!complete.ok) throw new Error(finished.error || copy.uploadFailed);
  }

  async function readAll(retry = false) {
    if (!checkId) return;
    if (readLoop.current) {
      readAgain.current = true;
      return;
    }
    readLoop.current = true;
    setError("");
    setCanRetryRead(false);
    let guard = 0;
    try {
      let preparedDone = false;
      const prepareLoop = (async () => {
        let prepareGuard = 0;
        while (prepareGuard < 120) {
          prepareGuard += 1;
          const prepared = await fetch(`/api/checks/${checkId}/prepare`, { method: "POST" });
          const prep = await prepared.json().catch(() => ({}));
          if (prepared.status === 504 || prepared.status === 502) {
            pendingRoute504.current += 1;
            await new Promise((resolve) => setTimeout(resolve, 1500));
            continue;
          }
          if (!prepared.ok) throw new Error(prep.error || copy.readStopped);
          if (!prep.done) {
            setBusy(`${copy.preparing} ${prep.filename ?? ""} · ${copy.page} ${prep.pageNumber ?? ""} / ${prep.pageCount ?? ""}`);
            continue;
          }
          break;
        }
        preparedDone = true;
      })();
      const inFlight = new Set<string>();
      const failures: { filename: string; pageNumber: number; error: string }[] = [];
      guard = 0;
      while (guard < 2500) {
        guard += 1;
        setBusy(copy.reading);
        const detailRes = await fetch(`/api/checks/${checkId}`);
        const detailBody = await detailRes.json().catch(() => ({}));
        const pages = (detailBody.pages ?? []) as PageInfo[];
        const preparing = !preparedDone || (detailBody.documents ?? []).some((doc: { read_status: string }) => doc.read_status === "preparing");
        const pendingPages = pages.filter((page) => (page.read_status === "pending" || (["reading", "second", "third"].includes(page.read_status) && !inFlight.has(page.id))) && !inFlight.has(page.id));
        for (const page of pendingPages) {
          inFlight.add(page.id);
          void fetch(`/api/checks/${checkId}/read`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ pageId: page.id, retry: retry && guard === 1, route504: pendingRoute504.current }),
          }).then(async (res) => {
            if (res.status === 504 || res.status === 502) pendingRoute504.current += 1;
            const data = await res.json().catch(() => ({}));
            if (data.failures?.length) failures.push(...data.failures);
            if (!res.ok || data.error) throw new Error(data.error || `${copy.readStopped} (${res.status})`);
          }).catch((error) => {
            failures.push({ filename: page.id, pageNumber: page.page_number, error: error instanceof Error ? error.message : copy.readStopped });
          }).finally(() => {
            inFlight.delete(page.id);
          });
        }
        await refreshDetail(checkId);
        const latest = await fetch(`/api/checks/${checkId}`);
        const body = await latest.json().catch(() => ({}));
        const latestPages = (body.pages ?? []) as PageInfo[];
        const still = latestPages.some((page) => ["pending", "orienting", "reading", "second", "third"].includes(page.read_status)) || inFlight.size > 0 || preparing;
        const doneCount = latestPages.filter((page) => page.read_status === "read").length;
        setBusy(`${copy.reading} · ${doneCount} / ${latestPages.length} ${copy.pagesDone}`);
        if (!still) {
          if (failures.length) {
            setCanRetryRead(true);
            setError(failures.map((item) => `${item.filename}, ${copy.page} ${item.pageNumber}: ${item.error}`).join(" "));
          }
          if (body.check?.result_json) {
            setStep(3);
            setStepChosen(true);
          }
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 800));
      }
      await prepareLoop;
      setBusy("");
    } catch (error) {
      setBusy("");
      setCanRetryRead(true);
      setError(error instanceof Error ? error.message : copy.readStopped);
      await refreshDetail(checkId);
    } finally {
      readLoop.current = false;
      if (readAgain.current) {
        readAgain.current = false;
        void readAll(false);
      }
    }
  }

  async function rereadAll() {
    if (!checkId) return;
    setBusy(copy.readingPages);
    setError("");
    setCanRetryRead(false);
    setDetail((current) => current ? { ...current, check: { ...current.check, result_json: null, outcome: null } } : current);
    const reset = await fetch(`/api/checks/${checkId}/read`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reread: true }),
    });
    const resetBody = await reset.json().catch(() => ({}));
    if (!reset.ok) {
      setBusy("");
      setCanRetryRead(true);
      setError(resetBody.error || `${copy.readStopped} (${reset.status})`);
      await refreshDetail(checkId);
      return;
    }
    await refreshDetail(checkId);
    setBusy("");
    await readAll(false);
  }

  async function retryPage(pageId: string) {
    if (!checkId) return;
    setBusy(copy.reading);
    setError("");
    const res = await fetch(`/api/checks/${checkId}/read`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ retry: true, pageId }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy("");
    if (!res.ok) setError(data.error || copy.readStopped);
    await refreshDetail(checkId);
    if (!data.done) await readAll(false);
  }

  async function saveDetails() {
    if (!checkId) return;
    const problem = keyDetailsError(details);
    if (problem) {
      setFormError(problem);
      return;
    }
    setFormError("");
    setError("");
    const res = await fetch(`/api/checks/${checkId}/details`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ details, readOtherPapers }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setFormError(data.error || "Could not save the details.");
      return;
    }
    await refreshDetail(checkId);
    setStep(2);
    setStepChosen(true);
  }

  async function compare() {
    if (!checkId) return;
    setBusy(copy.compare);
    setError("");
    const res = await fetch(`/api/checks/${checkId}/compare`, { method: "POST" });
    const data = await res.json();
    setBusy("");
    if (!res.ok) {
      setError(data.error || "Could not compare.");
      return;
    }
    await refreshDetail(checkId);
    setStep(3);
    setStepChosen(true);
  }

  async function removeCheck() {
    if (!checkId) return;
    await fetch(`/api/checks/${checkId}`, { method: "DELETE" });
    window.location.href = "/";
  }

  const unreadCount = detail?.pages.filter((page) => !["read", "error", "skipped"].includes(page.read_status)).length ?? 0;
  const result = unreadCount === 0 ? detail?.check.result_json ?? null : null;
  const hasExport = detail?.documents.some((doc) => doc.role === "export_certificate") ?? false;
  const hasEarlier = Boolean(readKeyDetails(detail?.check.key_details));
  const detailsReady = hasEarlier;

  useEffect(() => {
    if (!detail || stepChosen) return;
    if (detail.check.result_json) setStep(3);
    else if (detail.documents.some((doc) => doc.role === "export_certificate")) setStep(2);
    else if (readKeyDetails(detail.check.key_details)) setStep(2);
    else setStep(1);
    setStepChosen(true);
  }, [detail, stepChosen]);

  return (
    <main className={dark ? "app dark" : "app"}>
      <header className="top">
        <img className="logo" src="/logo.png" alt="Premier Pet Travel" />
        <div className="brand">
          <h1>{copy.subtitle}</h1>
          <p>{copy.title}{name ? ` · ${name}` : ""}</p>
        </div>
        <button className="lang" type="button" onClick={() => setDark((value) => { localStorage.setItem("ppt-dark", value ? "0" : "1"); return !value; })}>{dark ? copy.lightMode : copy.darkMode}</button>
        <button className="lang" type="button" onClick={toggleLang}>{lang === "en" ? "ES" : "EN"}</button>
      </header>

      {simulated && !hosted && <div className="notice">{copy.simulated}</div>}
      {!readerReady && <div className="notice">{copy.readerMissing}</div>}
      {error && (
        <div className="notice">
          <p>{error}</p>
          {canRetryRead && checkId && (
            <button className="primary" type="button" onClick={() => readAll(true)}>{copy.tryAgain}</button>
          )}
        </div>
      )}
      {busy && <div className="notice">{busy}</div>}

      {!checkId && (
        <>
          <section className="card">
            <div className="spread">
              <h2>{copy.title}</h2>
              <button className="ghost" type="button" onClick={() => setCreating((value) => !value)}>{copy.newCheck}</button>
            </div>
            {creating && (
              <form onSubmit={createCheck}>
                <label>{copy.petOrAwb}</label>
                <input value={title} onChange={(event) => setTitle(event.target.value)} required />
                <label>{copy.destination}</label>
                <select value={destination} onChange={(event) => setDestination(event.target.value)}>
                  <option value="AE">{copy.dubai}</option>
                  <option value="OTHER">{copy.other}</option>
                </select>
                <label>{copy.origin}</label>
                <input value={origin} onChange={(event) => setOrigin(event.target.value)} />
                <label>{copy.travelDate}</label>
                <DateField id="travel-date" value={travelDate} hint={copy.dateHint} onChange={setTravelDate} />
                <div style={{ marginTop: 14 }}>
                  <button className="primary" type="submit">{copy.create}</button>
                </div>
              </form>
            )}
          </section>
          {!listLoaded && <p className="muted" style={{ marginTop: 16 }}>{copy.loading}</p>}
          {listLoaded && checks.length === 0 && <p className="muted" style={{ marginTop: 16 }}>{copy.empty}</p>}
          {checks.length > 0 && <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={copy.searchChecks} aria-label={copy.searchChecks} />}
          {checks.length > 0 && (
            <div className="filter-row">
              {(["all", "attention", "upcoming", "done"] as const).map((filter) => (
                <button key={filter} className={listFilter === filter ? "ghost selected" : "ghost"} type="button" onClick={() => setListFilter(filter)}>{filter === "all" ? copy.filterAll : filter === "attention" ? copy.filterAttention : filter === "upcoming" ? copy.filterUpcoming : copy.filterDone}</button>
              ))}
            </div>
          )}
          <p className="muted small">{copy.retention.replace("{n}", String(RETENTION_DAYS))}</p>
          {checks.length > 0 && <button className="quiet" type="button" onClick={() => { if (window.confirm(copy.retentionConfirm)) void fetch("/api/checks/retention", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: true }) }).then(() => refreshList()); }}>{copy.retentionDelete}</button>}
          {checks.length > 0 && checks.filter((check) => check.title.toLowerCase().includes(query.trim().toLowerCase())).filter((check) => matchesFilter(check, listFilter)).length === 0 && <p className="muted">{query.trim() ? copy.noMatches : copy.noFilterMatches}</p>}
          {checks.filter((check) => check.title.toLowerCase().includes(query.trim().toLowerCase())).filter((check) => matchesFilter(check, listFilter)).map((check) => (
            <Link className="check-link" href={`/checks/${check.id}`} key={check.id}>
              <div className="spread">
                <strong>{check.title}</strong>
                <OutcomePill outcome={check.outcome} copy={copy} />
              </div>
              <div className="muted small">{check.destination === "AE" ? copy.dubai : copy.other} · {check.created_by_name}{check.travel_date ? ` · ${check.travel_date}` : ""}{check.origin ? ` · ${check.origin}` : ""}</div>
            </Link>
          ))}
        </>
      )}

      {checkId && detail && (
        <>
          <div className="spread" style={{ marginTop: 14 }}>
            <Link className="text-link" href="/">{copy.back}</Link>
            <button className="quiet" type="button" onClick={() => setConfirmDelete(true)}>{copy.delete}</button>
          </div>
          {confirmDelete && (
            <div className="notice">
              <p>{copy.confirmDelete}</p>
              <div className="row">
                <button className="danger" type="button" onClick={removeCheck}>{copy.confirmDeleteAction}</button>
                <button className="ghost" type="button" onClick={() => setConfirmDelete(false)}>{copy.cancel}</button>
              </div>
            </div>
          )}
          <section className="card">
            <h2>{detail.check.title}</h2>
            <p className="muted">{detail.check.destination === "AE" ? copy.dubai : copy.other}{detail.check.origin ? ` · ${detail.check.origin}` : ""}{detail.check.travel_date ? ` · ${detail.check.travel_date}` : ""}</p>
          </section>
          <ol className="stage-progress">
            <li className="done">{copy.stageCreate}</li>
            <li className={detail.check.key_details || detail.check.result_json ? "done" : "current"}>{copy.stageDetails}</li>
            <li className={detail.documents.some((doc) => doc.role === "export_certificate") ? "done" : detail.check.key_details ? "current" : ""}>{copy.stageUpload}</li>
            <li className={detail.check.result_json ? "done" : detail.documents.some((doc) => doc.role === "export_certificate") ? "current" : ""}>{copy.stageVerify}</li>
            <li className={detail.check.approved_by ? "done" : detail.check.result_json ? "current" : ""}>{copy.stageReview}</li>
          </ol>
          <div className="steps" role="tablist" aria-label={copy.currentStep}>
            <button type="button" className={step === 1 ? "current" : hasEarlier ? "done" : ""} aria-current={step === 1 ? "step" : undefined} onClick={() => { setStep(1); setStepChosen(true); }}>{copy.step1}</button>
            <button type="button" className={step === 2 ? "current" : hasExport ? "done" : ""} aria-current={step === 2 ? "step" : undefined} onClick={() => { setStep(2); setStepChosen(true); }}>{copy.step2}</button>
            <button type="button" className={step === 3 ? "current" : result ? "done" : ""} aria-current={step === 3 ? "step" : undefined} onClick={() => { setStep(3); setStepChosen(true); }}>{copy.step3}</button>
          </div>
          <p className="step-now">{copy.currentStep}: {step === 1 ? copy.step1 : step === 2 ? copy.step2 : copy.step3}</p>

          {step === 3 && result && <ResultView result={result} detail={detail} lang={lang} copy={copy} checkId={checkId} onSaved={() => refreshDetail(checkId)} />}
          {step === 3 && !result && (
            <section className="card">
              <h2>{copy.step3}</h2>
              <p className="muted">{unreadCount === 1 ? copy.stillReadingOne : unreadCount > 0 ? copy.stillReading.replace("{n}", String(unreadCount)) : busy ? copy.readingPages : detail.pages.length > 0 && detail.pages.every((page) => page.read_status === "read" || page.read_status === "error" || page.read_status === "skipped") ? copy.readyToCheck : detail.documents.length > 0 ? copy.resultUnread : copy.resultPending}</p>
              <button className="primary" type="button" onClick={() => { setStep(hasExport ? 2 : 1); setStepChosen(true); }}>
                {hasExport ? copy.step2 : copy.step1}
              </button>
            </section>
          )}

          {step === 1 && (
            <section className="card">
              <h2>{copy.step1}</h2>
              <p className="muted">{copy.keyHint}</p>
              <form className="key-form" onSubmit={(event) => { event.preventDefault(); void saveDetails(); }}>
                <label htmlFor="key-microchip">{copy.microchip}</label>
                <input id="key-microchip" inputMode="numeric" autoComplete="off" value={details.microchip} onChange={(event) => setDetails({ ...details, microchip: event.target.value })} />
                <label htmlFor="key-rabies-date">{copy.rabiesDate}</label>
                <DateField id="key-rabies-date" value={details.rabiesDate} hint={copy.dateHint} onChange={(value) => setDetails({ ...details, rabiesDate: value })} />
                <label htmlFor="key-rabies-batch">{copy.rabiesBatch}</label>
                <input id="key-rabies-batch" autoComplete="off" value={details.rabiesBatch} onChange={(event) => setDetails({ ...details, rabiesBatch: event.target.value })} />
                <label htmlFor="key-breed">{copy.breed}</label>
                <input id="key-breed" autoComplete="off" value={details.breed} onChange={(event) => setDetails({ ...details, breed: event.target.value })} />
                <label htmlFor="key-dob">{copy.dateOfBirth}</label>
                <DateField id="key-dob" value={details.dateOfBirth} hint={copy.dateHint} onChange={(value) => setDetails({ ...details, dateOfBirth: value })} />
                <label htmlFor="key-sex">{copy.sex}</label>
                <select id="key-sex" value={details.sex} onChange={(event) => setDetails({ ...details, sex: event.target.value })}>
                  <option value=""></option>
                  <option value="Female">{copy.sexFemale}</option>
                  <option value="Male">{copy.sexMale}</option>
                </select>
                <label htmlFor="key-neutered">{copy.neutered}</label>
                <select id="key-neutered" value={details.neutered} onChange={(event) => setDetails({ ...details, neutered: event.target.value })}>
                  <option value=""></option>
                  <option value="yes">{copy.neuteredYes}</option>
                  <option value="no">{copy.neuteredNo}</option>
                </select>
                <label className="check-line">
                  <input type="checkbox" checked={readOtherPapers} onChange={(event) => setReadOtherPapers(event.target.checked)} />
                  {copy.alsoRead}
                </label>
                {formError && <p className="form-error" role="alert">{formError}</p>}
                <div style={{ marginTop: 14 }}>
                  <button className="primary" type="submit">{copy.saveDetails}</button>
                </div>
              </form>
              <MasterPanel detail={detail} copy={copy} checkId={checkId} onSaved={() => refreshDetail(checkId)} onError={setError} />
              <p className="muted" style={{ marginTop: 16 }}>{copy.earlierHelp}</p>
              {EARLIER.filter((item) => item.role !== "permit" || detail.check.destination === "AE").map((item) => (
                <UploadSlot
                  key={item.role}
                  label={copy[item.key]}
                  hint={copy.optional}
                  docs={detail.documents.filter((doc) => doc.role === item.role)}
                  pages={detail.pages}
                  copy={copy}
                  lang={lang}
                  onFiles={(files) => upload(item.role, files)}
                  onRemove={async (documentId) => {
                    await fetch(`/api/checks/${checkId}/documents/${documentId}`, { method: "DELETE" });
                    await refreshDetail(checkId);
                  }}
                />
              ))}
              {readOtherPapers && passportReady(detail) && (detail.pages.some((page) => page.read_status === "hold") || changingPicks) && (
                <PassportPicker
                  checkId={checkId}
                  pages={passportPageList(detail)}
                  picked={pickedPages}
                  copy={copy}
                  onToggle={(pageId) => setPickedPages((current) => current.includes(pageId) ? current.filter((id) => id !== pageId) : [...current, pageId])}
                  onConfirm={async () => {
                    if (!pickedPages.length) {
                      setError(copy.passportPickNeed);
                      return;
                    }
                    setError("");
                    const res = await fetch(`/api/checks/${checkId}/passport-pages`, {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ pageIds: pickedPages }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) {
                      setError(data.error || copy.passportPickNeed);
                      return;
                    }
                    setChangingPicks(false);
                    await refreshDetail(checkId);
                    if (readerReady) await readAll(false);
                  }}
                />
              )}
              {readOtherPapers && passportReady(detail) && !detail.pages.some((page) => page.read_status === "hold") && !changingPicks && passportPageList(detail).length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <button className="ghost" type="button" onClick={() => {
                    setPickedPages(passportPageList(detail).filter((page) => page.read_status !== "skipped").map((page) => page.id));
                    setChangingPicks(true);
                  }}>{copy.passportPickChange}</button>
                </div>
              )}
            </section>
          )}

          {detail.pages.some((page) => page.read_status === "error") && (
            <section className="card">
              {detail.pages.filter((page) => page.read_status === "error").map((page) => {
                const doc = detail.documents.find((item) => item.id === page.document_id);
                return (
                  <div className="spread" key={page.id} style={{ marginTop: 8 }}>
                    <span className="small">{doc?.filename} · {copy.page} {page.page_number}: {page.error}</span>
                    <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => retryPage(page.id)}>{copy.retryPage}</button>
                  </div>
                );
              })}
            </section>
          )}

          <details className="review-box">
            <summary>{copy.technical}</summary>
            <p className="small">{attemptSummary(detail.pages, detail.check.route_504s ?? 0)}</p>
            {detail.pages.map((page) => {
              const doc = detail.documents.find((item) => item.id === page.document_id);
              return (
                <p className="small" key={page.id}>
                  {doc?.filename} · {copy.page} {page.page_number} · {page.read_status} · attempts {page.read_attempt ?? 0} · {page.read_model ?? "—"} · {page.read_effort ?? "—"} · {page.read_fallback ?? "—"} · {page.read_duration_ms ?? (page.read_started_ms ? Date.now() - page.read_started_ms : "—")} ms · {page.read_http_status ?? "—"} · {page.read_error_type ?? "—"} · tokens {page.read_prompt_tokens ?? "—"}/{page.read_completion_tokens ?? "—"}{page.error ? ` · ${page.error}` : ""}
                </p>
              );
            })}
            <button className="ghost" type="button" onClick={() => {
              const payload = detail.pages.map((page) => ({
                page: page.page_number,
                rotation: page.read_rotation ?? 0,
                first: page.first_json ?? null,
                second: page.second_json ?? null,
                third: page.third_json ?? null,
              }));
              void navigator.clipboard.writeText(JSON.stringify(payload));
            }}>{copy.copyRaw}</button>
            <button className="ghost" type="button" onClick={() => { void fetch(`/api/checks/${detail.check.id}/recompare`, { method: "POST" }).then(() => refreshDetail(detail.check.id)); }}>{copy.recompareStored}</button>
          </details>

          <div style={{ marginTop: 12 }}>
            <button className="ghost" type="button" disabled={Boolean(busy) || !readerReady} onClick={() => { if (window.confirm(copy.confirmReadAgain)) void rereadAll(); }}>{copy.readAgain}</button>
          </div>
          {detail.pages.some((page) => page.read_status === "read") && !result && (
            <ReviewPanel detail={detail} copy={copy} lang={lang} open={false} focus={null} onToggle={() => undefined} onSaved={() => refreshDetail(checkId)} />
          )}

          {detail.pages.some((page) => page.read_seconds != null) && (
            <p className="read-footer">{readFooter(detail.pages, copy)}</p>
          )}

          {step === 2 && (
            <section className="card">
              <h2>{copy.step2}</h2>
              <p className="muted">{copy.certHelp}</p>
              <UploadSlot
                label={copy.certificate}
                hint={copy.required}
                docs={detail.documents.filter((doc) => doc.role === "export_certificate")}
                pages={detail.pages}
                copy={copy}
                lang={lang}
                replaceLabel={hasExport ? copy.replace : undefined}
                onFiles={(files, replace) => upload("export_certificate", files, Boolean(replace))}
                onRemove={async (documentId) => {
                  await fetch(`/api/checks/${checkId}/documents/${documentId}`, { method: "DELETE" });
                  await refreshDetail(checkId);
                }}
              />
              <UploadSlot
                label={copy.anexo}
                hint={copy.optional}
                docs={detail.documents.filter((doc) => doc.role === "anexo_c")}
                pages={detail.pages}
                copy={copy}
                lang={lang}
                onFiles={(files) => upload("anexo_c", files)}
                onRemove={async (documentId) => {
                  await fetch(`/api/checks/${checkId}/documents/${documentId}`, { method: "DELETE" });
                  await refreshDetail(checkId);
                }}
              />
              {!detailsReady && <p className="muted">{copy.detailsNeeded}</p>}
              <div className="row" style={{ marginTop: 14 }}>
                <button className="ghost" type="button" disabled={Boolean(busy) || !readerReady || !detailsReady} onClick={() => readAll(true)}>{copy.read}</button>
              </div>
              <LivePages detail={detail} copy={copy} />
              <div style={{ marginTop: 10 }}>
                <button className="primary" type="button" disabled={Boolean(busy) || !hasExport} onClick={compare}>{copy.compare}</button>
              </div>
            </section>
          )}

        </>
      )}
    </main>
  );
}

function MasterPanel({ detail, copy, checkId, onSaved, onError }: { detail: Detail; copy: ReturnType<typeof t>; checkId: string; onSaved: () => void; onError: (message: string) => void }) {
  const record = detail.check.master_record;
  if (!record) return null;
  const passportPages = detail.pages.filter((page) => detail.documents.some((doc) => doc.id === page.document_id && doc.role === "passport") && page.read_status === "read");
  return (
    <div style={{ marginTop: 16 }}>
      <h3>{copy.masterRecord}</h3>
      {record.confirmed ? <p className="muted">{copy.masterConfirmed}</p> : null}
      {record.uncertain.length > 0 && <p className="form-error" role="alert">{copy.masterUncertain}: {record.uncertain.join(", ")}</p>}
      {Object.entries(record.fields).filter(([, field]) => field.value).map(([key, field]) => (
        <p className="small" key={key}>{key}: {field.value} · {field.source}{field.page ? ` · ${copy.page} ${field.page}` : ""}</p>
      ))}
      {passportPages.length > 0 && (
        <div className="page-pick">
          {passportPages.map((page) => (
            <img key={page.id} src={`/api/checks/${checkId}/pages/${page.id}`} alt={`${copy.page} ${page.page_number}`} />
          ))}
        </div>
      )}
      {!record.confirmed && (
        <button className="primary" type="button" onClick={async () => {
          const res = await fetch(`/api/checks/${checkId}/master`, { method: "POST" });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) onError(data.error || copy.masterUncertain);
          else onSaved();
        }}>{copy.masterConfirm}</button>
      )}
    </div>
  );
}

function ComparisonMatrix({ result, copy, lang }: { result: CheckResult; copy: ReturnType<typeof t>; lang: Lang }) {
  const rows = result.findings.filter((item) => item.certificateValue || item.earlierValue || item.paperValues?.length).slice(0, 40);
  if (!rows.length) return null;
  const papers = [...new Set(rows.flatMap((item) => (item.paperValues?.length ? item.paperValues.map((paper) => paper.paper) : [item.leftLabel || "certificate", item.rightLabel || item.earlierSource || "reference"])))];
  return (
    <div className="matrix-wrap">
      <h3>{copy.comparisonMatrix}</h3>
      <table className="matrix">
        <thead>
          <tr>
            <th>{copy.field}</th>
            {papers.map((paper) => <th key={paper}>{paper}</th>)}
            <th>{copy.status}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => (
            <tr key={item.id}>
              <td>{item.field}</td>
              {papers.map((paper) => {
                const value = item.paperValues?.find((entry) => entry.paper === paper)?.value
                  ?? (paper === (item.leftLabel || "certificate") ? item.certificateValue : paper === (item.rightLabel || item.earlierSource || "reference") ? item.earlierValue : null);
                return <td key={paper}>{value || "—"}</td>;
              })}
              <td>{findingStatusLabel(findingStatus(item.severity), lang)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ResultCounts({ result, detail, copy }: { result: CheckResult; detail: Detail; copy: ReturnType<typeof t> }) {
  const critical = result.findings.filter((item) => item.severity === "problem").length;
  const warnings = result.findings.filter((item) => item.severity === "warning").length;
  const missing = result.findings.filter((item) => item.severity === "missing").length;
  const reviews = result.findings.filter((item) => item.severity === "check" || item.severity === "unreadable").length;
  return (
    <div className="counts">
      <p>{copy.documentsUploaded}: {detail.documents.length}</p>
      <p>{copy.checksDone}: {result.findings.length}</p>
      <p>{copy.criticalCount}: {critical}</p>
      <p>{copy.warningCount}: {warnings}</p>
      <p>{copy.missingCount}: {missing}</p>
      <p>{copy.reviewCount}: {reviews}</p>
    </div>
  );
}

function CompliancePanel({ destination, copy }: { destination: string; copy: ReturnType<typeof t> }) {
  const rules = rulesFor(destination);
  return (
    <div style={{ marginTop: 12 }}>
      <h3>{copy.complianceTitle}</h3>
      <p className="muted">{copy.consistencyNote}</p>
      {rules.length === 0 && <p className="muted">{copy.noRules}</p>}
      {rules.map((rule) => (
        <p className="small" key={rule.id}>{rule.title} · {rule.verified ? copy.ruleVerified : copy.ruleUnverified} · {rule.source} · {rule.version}</p>
      ))}
    </div>
  );
}

function TokenSummary({ pages, copy }: { pages: PageInfo[]; copy: ReturnType<typeof t> }) {
  const prompt = pages.reduce((sum, page) => sum + Number(page.read_prompt_tokens ?? 0), 0);
  const completion = pages.reduce((sum, page) => sum + Number(page.read_completion_tokens ?? 0), 0);
  if (!prompt && !completion) return null;
  return <p className="muted small">{copy.tokenSummary}: {prompt} + {completion}</p>;
}

function ApprovalPanel({ detail, result, copy, checkId, onSaved }: { detail: Detail; result: CheckResult; copy: ReturnType<typeof t>; checkId: string; onSaved: () => void }) {
  const [error, setError] = useState("");
  if (detail.check.approved_by) return <p>{copy.approvedBy} {detail.check.approved_by}</p>;
  const ready = canApprove(result.findings, result.outcome);
  return (
    <div style={{ marginTop: 12 }}>
      {!ready && <p className="muted">{copy.approveBlocked}</p>}
      {error && <p className="form-error">{error}</p>}
      <button className="primary" type="button" disabled={!ready} onClick={async () => {
        const res = await fetch(`/api/checks/${checkId}/approve`, { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) setError(data.error || copy.approveBlocked);
        else onSaved();
      }}>{copy.approve}</button>
    </div>
  );
}

function AuditTrail({ audit, copy }: { audit: NonNullable<Detail["audit"]>; copy: ReturnType<typeof t> }) {
  if (!audit.length) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <h3>{copy.auditTitle}</h3>
      {audit.map((event) => (
        <p className="small" key={event.id}>{event.created_at} · {event.kind} · {event.field ?? ""} · {event.previous_value ?? "—"} → {event.next_value ?? "—"} · {event.reason ?? ""} · {event.actor_name}</p>
      ))}
    </div>
  );
}

function matchesFilter(check: CheckSummary, filter: "all" | "attention" | "upcoming" | "done"): boolean {
  if (filter === "all") return true;
  if (filter === "done") return check.outcome === "all_good" || check.status === "approved";
  if (filter === "attention") return check.outcome === "problems" || check.outcome === "needs_look" || check.status === "reading";
  const parsed = check.travel_date ? Date.parse(check.travel_date.split("/").reverse().join("-")) : NaN;
  if (!Number.isFinite(parsed)) return false;
  const days = (parsed - Date.now()) / 86400000;
  return days >= 0 && days <= 14;
}

function ChipDigits({ value, other }: { value: string; other: string | null }) {
  const diffs = new Set(chipDigitDiff(value, other));
  const digits = value.replace(/\D/g, "");
  if (!digits || !other) return <>{value}</>;
  return <>{digits.split("").map((digit, index) => <span key={index} className={diffs.has(index + 1) ? "chip-diff" : undefined}>{digit}</span>)}</>;
}

function showValue(field: string, value: string): string {
  if (!/date|birth|valid/i.test(field)) return value;
  return formatDayMonthYear(value) || value;
}

function DateField({ id, value, hint, onChange }: { id: string; value: string; hint: string; onChange: (value: string) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const iso = parseDate(value) ?? "";
  return (
    <div className="date-field">
      <input id={id} inputMode="numeric" placeholder={hint} autoComplete="off" value={value} onChange={(event) => onChange(event.target.value)} onBlur={() => onChange(staffDate(value))} />
      <button className="ghost" type="button" onClick={() => picker.current?.showPicker()}>▾</button>
      <input
        ref={picker}
        className="date-native"
        type="date"
        tabIndex={-1}
        value={iso}
        onChange={(event) => onChange(formatDayMonthYear(event.target.value))}
      />
    </div>
  );
}

function LivePages({ detail, copy }: { detail: Detail; copy: ReturnType<typeof t> }) {
  const typed = readKeyDetails(detail.check.key_details);
  if (!typed) return null;
  const certIds = new Set(detail.documents.filter((doc) => doc.role === "export_certificate" || doc.role === "anexo_c").map((doc) => doc.id));
  const pages = detail.pages.filter((page) => certIds.has(page.document_id) && page.read_status === "read" && page.extraction_json);
  if (!pages.length) return null;
  return (
    <div style={{ marginTop: 16 }}>
      <h3>{copy.liveResults}</h3>
      {pages.map((page) => {
        const rows = livePageRows(typed, page.extraction_json!);
        return (
          <div key={page.id}>
            <p className="small">{copy.page} {page.page_number}</p>
            {rows.map((row) => (
              <div className={`live-row ${row.tone}`} key={`${page.id}-${row.field}`}>
                <div><span>{row.field}</span><strong>{row.certificate || copy.unreadValue}</strong></div>
                <div><span>{copy.typedValue}</span><strong>{row.typed}</strong></div>
                {row.note && <div className="small">{copy.readUnsure}</div>}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function passportPageList(detail: Detail): PageInfo[] {
  const ids = new Set(detail.documents.filter((doc) => doc.role === "passport").map((doc) => doc.id));
  return detail.pages.filter((page) => ids.has(page.document_id)).sort((left, right) => left.page_number - right.page_number);
}

function passportReady(detail: Detail): boolean {
  const docs = detail.documents.filter((doc) => doc.role === "passport");
  if (!docs.length) return false;
  return docs.every((doc) => {
    const pages = detail.pages.filter((page) => page.document_id === doc.id);
    return doc.read_status !== "preparing" && (doc.page_count ?? 0) > 0 && pages.length >= (doc.page_count ?? 0);
  });
}

function OutcomePill({ outcome, copy }: { outcome: string | null; copy: ReturnType<typeof t> }) {
  if (outcome === "all_good") return <span className="pill good">{copy.allGood}</span>;
  if (outcome === "problems") return <span className="pill bad">{copy.problems}</span>;
  if (outcome === "needs_look") return <span className="pill look">{copy.needsLook}</span>;
  return <span className="pill">{copy.open}</span>;
}

function PassportPicker(props: {
  checkId: string;
  pages: PageInfo[];
  picked: string[];
  copy: ReturnType<typeof t>;
  onToggle: (pageId: string) => void;
  onConfirm: () => void;
}) {
  const [zoom, setZoom] = useState<string | null>(null);
  return (
    <div style={{ marginTop: 14 }}>
      <p className="small">{props.copy.passportPickHint}</p>
      <div className="page-pick">
        {props.pages.map((page) => {
          const picked = props.picked.includes(page.id);
          const src = `/api/checks/${props.checkId}/pages/${page.id}`;
          return (
            <div key={page.id} className={picked ? "pick-card picked" : "pick-card"}>
              <button type="button" className="pick-zoom" onClick={() => setZoom(src)}>
                <img src={src} alt={`${props.copy.page} ${page.page_number}`} />
              </button>
              <button type="button" className={picked ? "picked" : ""} aria-pressed={picked} onClick={() => props.onToggle(page.id)}>
                {picked ? props.copy.pageSelected : props.copy.pageSelect} · {props.copy.page} {page.page_number}
              </button>
            </div>
          );
        })}
      </div>
      <div style={{ marginTop: 10 }}>
        <button className="primary" type="button" onClick={() => props.onConfirm()}>{props.copy.passportPick}</button>
      </div>
      {zoom && (
        <button type="button" className="zoom" onClick={() => setZoom(null)}>
          <img className="page-img zoom-fit" src={zoom} alt="" />
        </button>
      )}
    </div>
  );
}

function readFooter(pages: PageInfo[], copy: ReturnType<typeof t>): string {
  const timed = pages.filter((page) => page.read_seconds != null && page.read_status !== "skipped");
  const seconds = timed.map((page) => Number(page.read_seconds)).filter((value) => Number.isFinite(value));
  const slowest = seconds.length ? Math.max(...seconds) : 0;
  const total = seconds.reduce((sum, value) => sum + value, 0);
  const starts = timed.map((page) => Number(page.read_started_ms)).filter((value) => Number.isFinite(value) && value > 0);
  const ends = timed.map((page) => Number(page.read_started_ms) + Number(page.read_seconds) * 1000).filter((value) => Number.isFinite(value));
  const wall = starts.length && ends.length ? Math.max(0, (Math.max(...ends) - Math.min(...starts)) / 1000) : 0;
  return `${copy.readPages} ${timed.length} · ${copy.readSlowest} ${slowest.toFixed(1)}s · ${copy.readTotal} ${total.toFixed(1)}s · ${copy.readWall} ${wall.toFixed(1)}s`;
}

function UploadSlot(props: {
  label: string;
  hint: string;
  docs: DocumentInfo[];
  pages: PageInfo[];
  copy: ReturnType<typeof t>;
  lang: Lang;
  replaceLabel?: string;
  onFiles: (files: FileList | null, replace?: boolean) => void;
  onRemove: (documentId: string) => void;
}) {
  return (
    <div className="upload">
      <div className="spread">
        <strong>{props.label}</strong>
        <span className="muted small">{props.hint}</span>
      </div>
      {props.docs.map((doc) => {
        const pages = props.pages.filter((page) => page.document_id === doc.id);
        return (
          <div className="spread" key={doc.id} style={{ marginTop: 8 }}>
            <span className="small">{doc.filename} · {roleLabel(doc.role, props.lang)} · {pages.length === 1 ? `1 ${props.copy.pageOne}` : `${pages.length} ${props.copy.pages}`} · {pages.some((page) => page.read_status === "hold") ? props.copy.statusPick : emptyRead(doc) ? props.copy.statusEmpty : statusLabel(doc.read_status, props.copy)}</span>
            <button className="ghost" type="button" onClick={() => props.onRemove(doc.id)}>{props.copy.remove}</button>
          </div>
        );
      })}
      <div className="file-row">
        <label className="file-btn">
          {props.copy.takePhoto}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(event) => {
              props.onFiles(event.target.files, false);
              event.target.value = "";
            }}
          />
        </label>
        <label className="file-btn secondary">
          {props.copy.chooseFile}
          <input
            type="file"
            accept="application/pdf,image/*"
            multiple
            onChange={(event) => {
              props.onFiles(event.target.files, false);
              event.target.value = "";
            }}
          />
        </label>
        {props.replaceLabel && (
          <label className="file-btn secondary">
            {props.replaceLabel}
            <input
              type="file"
              accept="application/pdf,image/*"
              multiple
              onChange={(event) => {
                props.onFiles(event.target.files, true);
                event.target.value = "";
              }}
            />
          </label>
        )}
      </div>
    </div>
  );
}

function correctionPath(finding: Finding): string | null {
  if (finding.fieldPath?.startsWith("pets.") || finding.fieldPath === "awbNumber" || finding.fieldPath === "departureDate" || finding.fieldPath === "destinationAirport" || finding.fieldPath === "certificateNumber") {
    return finding.fieldPath;
  }
  if (finding.field === "microchip") return "pets.0.microchip";
  if (finding.field === "breed") return "pets.0.breed";
  if (finding.field === "sex") return "pets.0.sex";
  if (finding.field === "species") return "pets.0.species";
  if (finding.field === "date of birth") return "pets.0.dateOfBirth";
  if (finding.field === "rabies batch") return "pets.0.rabies.0.batch";
  if (finding.field === "rabies date") return "pets.0.rabies.0.dateGiven";
  if (finding.field === "rabies valid until") return "pets.0.rabies.0.validUntil";
  if (finding.field === "AWB number") return "awbNumber";
  if (finding.field === "departure date") return "departureDate";
  if (finding.field === "destination airport" || finding.field === "destination") return "destinationAirport";
  if (finding.field === "certificate number") return "certificateNumber";
  return null;
}

function attemptSummary(pages: PageInfo[], route504s = 0): string {
  let paid = 0;
  let polls = 0;
  let reader504 = 0;
  let replaced = 0;
  let firstAt = Number.POSITIVE_INFINITY;
  let lastAt = 0;
  for (const page of pages) {
    for (const entry of page.attempt_log ?? []) {
      const kind = entry.kind ?? (entry.reason.startsWith("paid") ? "paid" : entry.reason.startsWith("poll") || entry.reason.includes("504") ? "poll" : "other");
      if (kind === "paid" && entry.reason === "paid call") paid += 1;
      if (kind === "poll") polls += 1;
      if (entry.reason === "504 reader" || entry.reason === "504") reader504 += 1;
      if (entry.reason === "replaced once") replaced += 1;
      if (entry.at) {
        firstAt = Math.min(firstAt, entry.at);
        lastAt = Math.max(lastAt, entry.at);
      }
    }
  }
  if (!paid && !polls && !route504s) return "No reader attempts logged yet.";
  const elapsed = lastAt && Number.isFinite(firstAt) ? lastAt - firstAt : 0;
  const replacedBit = replaced ? `, replaced: ${replaced}` : "";
  return `paid calls: ${paid}, polls: ${polls}, 504s: ${reader504 + route504s} (route ${route504s}, reader ${reader504})${replacedBit}. Elapsed ${elapsed} ms.`;
}

function pageHasFields(page: PageInfo): boolean {
  const read = page.extraction_json;
  if (!read) return false;
  const pet = read.pets?.[0];
  return Boolean(pet?.microchip || pet?.rabies?.length || read.awbNumber || read.certificateNumber);
}

function emptyRead(doc: DocumentInfo): boolean {
  if (doc.read_status !== "read" || !doc.extraction_json) return false;
  const extraction = doc.extraction_json;
  const pet = extraction.pets[0];
  return !pet?.microchip.value && !pet?.rabies.length && !extraction.awbNumber.value && !extraction.certificateNumber.value && !extraction.permitNumber.value && !extraction.owner.value;
}

function statusLabel(status: string, copy: ReturnType<typeof t>): string {
  if (status === "read") return copy.statusRead;
  if (status === "error") return copy.statusError;
  if (status === "preparing") return copy.saved;
  if (status === "reading") return copy.reading;
  return copy.statusPending;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function ResultView(props: {
  result: CheckResult;
  detail: Detail;
  lang: Lang;
  copy: ReturnType<typeof t>;
  onSaved: () => void;
  checkId: string;
}) {
  const { result, copy, lang } = props;
  const banner = result.outcome === "all_good" ? "good" : result.outcome === "problems" ? "bad" : "look";
  const title = result.outcome === "all_good" ? copy.allGood : result.outcome === "problems" ? copy.problems : copy.needsLook;
  const [reviewOpen, setReviewOpen] = useState(false);
  const [focus, setFocus] = useState<Finding | null>(null);
  const groups = useMemo(() => ({
    problems: result.findings.filter((item) => item.severity === "problem"),
    look: result.findings.filter((item) => item.severity === "unreadable" || item.severity === "missing" || item.severity === "check"),
    warnings: result.findings.filter((item) => item.severity === "warning"),
  }), [result]);

  function correct(item: Finding) {
    setFocus(item);
    setReviewOpen(true);
  }

  return (
    <section className="card">
      <div className={`banner ${banner}`}>{title}</div>
      <p>{lang === "es" ? result.summaryEs : result.summaryEn}</p>
      {complianceNotice(props.detail.check.destination) && <p className="muted">{complianceNotice(props.detail.check.destination)}</p>}
      <ResultCounts result={result} detail={props.detail} copy={copy} />
      <p><a className="text-link" href={`/api/checks/${props.checkId}/report`}>{copy.downloadReport}</a></p>
      <ComparisonMatrix result={result} copy={copy} lang={lang} />
      <CompliancePanel destination={props.detail.check.destination} copy={copy} />
      <TokenSummary pages={props.detail.pages} copy={copy} />
      <ApprovalPanel detail={props.detail} result={result} copy={copy} checkId={props.checkId} onSaved={props.onSaved} />
      <AuditTrail audit={props.detail.audit ?? []} copy={copy} />
      {result.eyeConfirmed?.length ? (
        <ul>
          {result.eyeConfirmed.map((item) => (
            <li key={`${item.paper}-${item.field}-${item.value}`}>{item.paper}: {item.field} {item.value} · {item.confirmedBy}</li>
          ))}
        </ul>
      ) : null}
      <FindingList title={copy.problemsList} items={groups.problems} lang={lang} copy={copy} onPick={correct} checkId={props.detail.check.id} />
      <FindingList title={copy.checkList} items={groups.look.filter((item) => item.severity === "check")} lang={lang} copy={copy} onPick={correct} checkId={props.detail.check.id} />
      <FindingList title={copy.lookList} items={groups.look.filter((item) => item.severity !== "check")} lang={lang} copy={copy} onPick={correct} checkId={props.detail.check.id} />
      <FindingList title={copy.warnings} items={groups.warnings} lang={lang} copy={copy} onPick={correct} checkId={props.detail.check.id} />
      <ReviewPanel
        detail={props.detail}
        copy={copy}
        lang={lang}
        open={reviewOpen}
        focus={focus}
        onToggle={setReviewOpen}
        onSaved={props.onSaved}
      />
    </section>
  );
}

function EyeCheck({ item, checkId, copy, lang, picturesOnly = false }: { item: Finding; checkId: string; copy: ReturnType<typeof t>; lang: Lang; picturesOnly?: boolean }) {
  const [typed, setTyped] = useState("");
  const [big, setBig] = useState<string | null>(null);
  const choices = [...new Set((item.confirmValues?.length ? item.confirmValues : [item.certificateValue, ...(item.paperValues ?? []).flatMap((paper) => paper.value.split(";")), ...(item.earlierValue ?? "").split(";")]).map((value) => value?.trim()).filter((value): value is string => Boolean(value)))];
  async function confirm(value: string, side: "left" | "right") {
    const paper = side === "left" ? (item.leftLabel || "export certificate") : (item.rightLabel || item.earlierSource || "earlier papers");
    const documentId = side === "left" ? item.documentId : item.earlierDocumentId;
    if (!documentId) return;
    await fetch(`/api/checks/${checkId}/eye`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        documentId,
        fieldPath: side === "left" ? (item.fieldPath || "pets.0.microchip") : (item.earlierFieldPath || item.fieldPath || "pets.0.microchip"),
        field: item.field,
        paper,
        value,
      }),
    });
    window.location.reload();
  }
  return (
    <div className="closeups">
      {(item.pictures?.length ? item.pictures : [
        item.pageId ? { pageId: item.pageId, label: item.leftLabel || "export certificate", field: item.field, date: item.rowDate } : null,
        item.earlierPageId ? { pageId: item.earlierPageId, label: item.rightLabel || item.earlierSource || "earlier papers", field: item.field, date: item.rowDate } : null,
      ].filter((picture) => picture != null)).map((picture) => (
        <button key={`${picture.pageId}-${picture.label}`} type="button" className="quiet" onClick={() => setBig(`/api/checks/${checkId}/pages/${picture.pageId}/closeup?field=${encodeURIComponent(picture.field)}${picture.date ? `&date=${encodeURIComponent(picture.date)}` : ""}`)}>
          <img className="page-img" src={`/api/checks/${checkId}/pages/${picture.pageId}/closeup?field=${encodeURIComponent(picture.field)}${picture.date ? `&date=${encodeURIComponent(picture.date)}` : ""}`} alt="" onError={(event) => {
            const image = event.currentTarget;
            const full = `/api/checks/${checkId}/pages/${picture.pageId}`;
            if (image.src.includes("/closeup")) image.src = full;
            else image.closest("button")?.setAttribute("hidden", "");
          }} />
          <span>{sourceLabel(picture.label, lang)}</span>
        </button>
      ))}
      {!picturesOnly && <div>
        <p className="small">{copy.confirmEye}</p>
        {choices.map((value) => (
          <button key={value} className="ghost" type="button" onClick={() => confirm(value, value === item.certificateValue ? "left" : "right")}>{value}</button>
        ))}
        <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={copy.typeValue} />
        <button className="ghost" type="button" onClick={() => typed.trim() && confirm(typed.trim(), "right")}>{copy.confirmEye}</button>
      </div>}
      {big && (
        <div className="zoom" onClick={() => setBig(null)}>
          <img className="page-img" src={big} alt="" />
        </div>
      )}
    </div>
  );
}

function FindingList({ title, items, lang, copy, onPick, checkId }: { title: string; items: Finding[]; lang: Lang; copy: ReturnType<typeof t>; onPick: (item: Finding) => void; checkId: string }) {
  if (!items.length) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <h2>{title}</h2>
      {items.map((item) => (
        <button className="finding finding-btn" type="button" key={item.id} onClick={() => { if (item.certificateValue || item.earlierValue) onPick(item); }}>
          <strong>{fieldLabel(item.field, lang)}{item.petLabel ? ` · ${item.petLabel}` : ""} · {findingStatusLabel(findingStatus(item.severity), lang)}</strong>
          <div className="muted small">{correctiveAction(item, lang)}</div>
          {(item.certificateValue || item.earlierValue) ? (
            <>
              <div className="finding-values">
                {(item.paperValues?.length ? item.paperValues : [
                  { paper: item.leftLabel || copy.certificateValue, value: item.certificateValue ?? "—" },
                  { paper: item.rightLabel || copy.earlierValue, value: item.earlierValue ?? "—" },
                ]).map((paper) => (
                  <div key={`${paper.paper}-${paper.value}`}>
                    <span>{sourceLabel(paper.paper, lang)}</span>
                    <strong>{item.field === "microchip" ? <ChipDigits value={paper.value} other={paper.value === item.certificateValue ? item.earlierValue : item.certificateValue} /> : showValue(item.field, paper.value)}</strong>
                  </div>
                ))}
                {item.earlierSource && (
                  <div>
                    <span>{copy.source}</span>
                    <strong>{sourceLabel(item.earlierSource, lang)}</strong>
                  </div>
                )}
              </div>
              <div className="muted small">{renderMessage(lang === "es" ? item.messageEs : item.messageEn)}</div>
              {(item.severity === "check" || item.severity === "problem") && Boolean(item.pageId || item.earlierPageId || item.pictures?.length) && (
                <EyeCheck item={item} checkId={checkId} copy={copy} lang={lang} picturesOnly={item.severity === "problem"} />
              )}
            </>
          ) : (
            <div>{renderMessage(lang === "es" ? item.messageEs : item.messageEn)}</div>
          )}
          {(item.certificateValue || item.earlierValue) && <div className="muted small">{copy.tapToCorrect}</div>}
        </button>
      ))}
    </div>
  );
}

type Reading = { path: string; label: string; value: string; pageId?: string; confidence?: string; ambiguous?: string[] };

function readingsFor(doc: DocumentInfo, lang: Lang, documents: DocumentInfo[] = [], pages: PageInfo[] = []): Reading[] {
  const marked = markReadings(documents.map((item) => item.extraction_json).filter((item): item is DocExtraction => Boolean(item)));
  const extraction = marked.find((item) => item.documentId === doc.extraction_json?.documentId) ?? doc.extraction_json;
  if (!extraction) return [];
  const rows: Reading[] = [];
  const add = (path: string, label: string, seen?: { value: string | null; pageId?: string; confidence?: string; ambiguous?: string[]; workedOut?: boolean }) => {
    const mark = seen?.workedOut && seen.value ? `${seen.value} (${lang === "es" ? "año tomado de la fecha de emisión" : "year taken from the execution date"})` : (seen?.value ?? "");
    rows.push({ path, label, value: mark, pageId: seen?.pageId, confidence: seen?.confidence, ambiguous: seen?.ambiguous });
  };
  add("certificateNumber", fieldLabel("certificate number", lang), extraction.certificateNumber);
  add("awbNumber", fieldLabel("AWB number", lang), extraction.awbNumber);
  add("departureDate", fieldLabel("departure date", lang), extraction.departureDate);
  add("destinationAirport", fieldLabel("destination", lang), extraction.destinationAirport);
  add("owner", fieldLabel("owner", lang), extraction.owner);
  add("consignee", lang === "es" ? "Destinatario" : "Consignee", extraction.consignee);
  add("permitValidUntil", fieldLabel("permit validity", lang), extraction.permitValidUntil);
  add("permitNumber", lang === "es" ? "Número de permiso" : "Permit number", extraction.permitNumber);
  add("arrivalDate", fieldLabel("arrival date", lang), extraction.arrivalDate);
  extraction.pets.forEach((pet, index) => {
    const prefix = extraction.pets.length > 1 ? `${lang === "es" ? "Animal" : "Pet"} ${index + 1} ` : "";
    add(`pets.${index}.microchip`, `${prefix}${fieldLabel("microchip", lang)}`, pet.microchip);
    for (const sighting of extraction.chipSightings ?? []) {
      if (sighting.pageId && sighting.pageId === pet.microchip.pageId && sighting.value === pet.microchip.value) continue;
      add(`pets.${index}.microchip.page.${sighting.page ?? sighting.pageId}`, `${prefix}${fieldLabel("microchip", lang)} · ${lang === "es" ? "página" : "page"} ${sighting.page ?? ""}`.trim(), { value: sighting.value, pageId: sighting.pageId, confidence: sighting.confidence });
    }
    add(`pets.${index}.species`, `${prefix}${fieldLabel("species", lang)}`, pet.species);
    add(`pets.${index}.breed`, `${prefix}${fieldLabel("breed", lang)}`, pet.breed);
    add(`pets.${index}.sex`, `${prefix}${fieldLabel("sex", lang)}`, pet.sex);
    add(`pets.${index}.dateOfBirth`, `${prefix}${fieldLabel("date of birth", lang)}`, pet.dateOfBirth);
    const seenRabies = new Set<string>();
    pet.rabies.forEach((row, rabiesIndex) => {
      const key = [row.dateGiven.value, row.validUntil.value, row.vaccineName.value, row.manufacturer.value, (row.batch.value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")].join("|");
      if (seenRabies.has(key)) return;
      seenRabies.add(key);
      add(`pets.${index}.rabies.${rabiesIndex}.dateGiven`, `${prefix}${fieldLabel("rabies date", lang)}`, row.dateGiven.implausible ? { ...row.dateGiven, confidence: "low" } : row.dateGiven);
      add(`pets.${index}.rabies.${rabiesIndex}.validUntil`, `${prefix}${fieldLabel("rabies valid until", lang)}`, row.validUntil.implausible ? { ...row.validUntil, confidence: "low" } : row.validUntil);
      const batch = batchLooksLikeDate(row.batch.value) ? { ...row.batch, confidence: row.batch.confidence === "unreadable" ? "unreadable" as const : "low" as const } : row.batch;
      add(`pets.${index}.rabies.${rabiesIndex}.batch`, `${prefix}${fieldLabel("rabies batch", lang)}`, batch);
      add(`pets.${index}.rabies.${rabiesIndex}.vaccineName`, `${prefix}${fieldLabel("rabies vaccine", lang)}`, row.vaccineName);
      add(`pets.${index}.rabies.${rabiesIndex}.manufacturer`, `${prefix}${fieldLabel("rabies manufacturer", lang)}`, row.manufacturer);
    });
    const seenVaccines = new Set<string>();
    pet.otherVaccines.forEach((row, vaccineIndex) => {
      const key = [row.disease, row.dateGiven.value, row.vaccineName.value, (row.batch.value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")].join("|");
      if (seenVaccines.has(key)) return;
      seenVaccines.add(key);
      add(`pets.${index}.otherVaccines.${vaccineIndex}.vaccineName`, `${prefix}${row.disease || "vaccine"}`, row.vaccineName);
      add(`pets.${index}.otherVaccines.${vaccineIndex}.dateGiven`, `${prefix}${row.disease || "vaccine"} date`, row.dateGiven.implausible ? { ...row.dateGiven, confidence: "low" } : row.dateGiven);
      add(`pets.${index}.otherVaccines.${vaccineIndex}.batch`, `${prefix}${row.disease || "vaccine"} batch`, row.batch);
    });
    const seenParasites = new Set<string>();
    pet.parasites.forEach((row, parasiteIndex) => {
      const key = [row.kind, row.date.value, row.product.value, row.manufacturer.value].join("|");
      if (seenParasites.has(key)) return;
      seenParasites.add(key);
      add(`pets.${index}.parasites.${parasiteIndex}.product`, `${prefix}${row.kind} product`, row.product);
      add(`pets.${index}.parasites.${parasiteIndex}.manufacturer`, `${prefix}${row.kind} maker`, row.manufacturer);
      add(`pets.${index}.parasites.${parasiteIndex}.date`, `${prefix}${row.kind} date`, row.date.implausible ? { ...row.date, confidence: "low" } : row.date);
    });
  });
  for (const page of pages.filter((item) => item.document_id === doc.id)) {
    const chip = page.extraction_json?.pets?.map((pet) => pet.microchip).find((value) => value);
    if (!chip) continue;
    if (rows.some((row) => row.pageId === page.id && row.path.includes("microchip") && row.value === chip)) continue;
    rows.push({ path: `page.${page.page_number}.microchip`, label: `${fieldLabel("microchip", lang)} · ${lang === "es" ? "página" : "page"} ${page.page_number}`, value: chip, pageId: page.id, confidence: "high" });
  }
  return rows.filter((row) => row.value || row.path.includes("microchip") || row.path.includes("batch"));
}

function ReviewPanel({ detail, copy, lang, open, focus, onToggle, onSaved }: {
  detail: Detail;
  copy: ReturnType<typeof t>;
  lang: Lang;
  open: boolean;
  focus: Finding | null;
  onToggle: (open: boolean) => void;
  onSaved: () => void;
}) {
  const readable = detail.documents.filter((doc) => doc.extraction_json);
  const [documentId, setDocumentId] = useState(readable.find((doc) => doc.role === "export_certificate")?.id ?? readable[0]?.id ?? "");
  const selected = readable.find((doc) => doc.id === documentId) ?? readable[0];
  const pages = detail.pages.filter((item) => item.document_id === selected?.id);
  const [pageId, setPageId] = useState(pages[0]?.id ?? "");
  const readings = selected ? readingsFor(selected, lang, detail.documents, detail.pages).filter((reading) => !pageId || !reading.pageId || reading.pageId === pageId) : [];
  const [fieldPath, setFieldPath] = useState(readings[0]?.path ?? "pets.0.microchip");
  const [value, setValue] = useState(readings[0]?.value ?? "");
  const [reason, setReason] = useState("");
  const [zoom, setZoom] = useState(1);
  const [turn, setTurn] = useState(0);
  const [viewerTab, setViewerTab] = useState<"document" | "readings">("document");

  useEffect(() => {
    if (!focus) return;
    const exportDoc = readable.find((doc) => doc.role === "export_certificate") ?? readable[0];
    const targetId = focus.documentId && readable.some((doc) => doc.id === focus.documentId) ? focus.documentId : exportDoc?.id;
    if (!targetId) return;
    const doc = readable.find((item) => item.id === targetId);
    const nextReadings = doc ? readingsFor(doc, lang, detail.documents, detail.pages) : [];
    const mapped = correctionPath(focus);
    const path = mapped && nextReadings.some((reading) => reading.path === mapped)
      ? mapped
      : focus.fieldPath && nextReadings.some((reading) => reading.path === focus.fieldPath)
        ? focus.fieldPath
        : nextReadings[0]?.path ?? "pets.0.microchip";
    const reading = nextReadings.find((item) => item.path === path);
    setDocumentId(targetId);
    setFieldPath(path);
    setValue(focus.certificateValue ?? reading?.value ?? "");
    setPageId(focus.pageId ?? reading?.pageId ?? detail.pages.find((page) => page.document_id === targetId)?.id ?? "");
    window.setTimeout(() => document.getElementById("reading-review")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }, [focus]);

  if (!selected) return null;

  function chooseDocument(id: string) {
    const doc = readable.find((item) => item.id === id);
    const nextPages = detail.pages.filter((item) => item.document_id === id);
    const nextReadings = doc ? readingsFor(doc, lang, detail.documents, detail.pages) : [];
    setDocumentId(id);
    setPageId(nextPages[0]?.id ?? "");
    setFieldPath(nextReadings[0]?.path ?? "pets.0.microchip");
    setValue(nextReadings[0]?.value ?? "");
  }

  function chooseReading(reading: Reading) {
    setFieldPath(reading.path);
    setValue(reading.value);
    if (reading.pageId) setPageId(reading.pageId);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    await fetch(`/api/checks/${detail.check.id}/corrections`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ documentId: selected!.id, fieldPath, value, reason }),
    });
    onSaved();
  }

  return (
    <details className="review-box" id="reading-review" open={open} onToggle={(event) => onToggle((event.target as HTMLDetailsElement).open)}>
      <summary>{copy.review}</summary>
      <p className="muted">{copy.readings}</p>
      <div className="viewer-tabs">
        <button className={viewerTab === "document" ? "primary" : "ghost"} type="button" onClick={() => setViewerTab("document")}>{copy.document}</button>
        <button className={viewerTab === "readings" ? "primary" : "ghost"} type="button" onClick={() => setViewerTab("readings")}>{copy.readings}</button>
      </div>
      <div className="review">
        <div className={viewerTab === "readings" ? "" : "viewer-hide"}>
          <label>{copy.document}</label>
          <select value={selected.id} onChange={(event) => chooseDocument(event.target.value)}>
            {readable.map((doc) => <option key={doc.id} value={doc.id}>{roleLabel(doc.role, lang)}</option>)}
          </select>
          <div className="reading-list">
            {readings.length === 0 && <p className="muted">{selected.read_status === "read" ? copy.statusEmpty : copy.noReading}</p>}
            {readings.map((reading) => (
              <button type="button" key={reading.path} onClick={() => chooseReading(reading)}>
                <strong>{reading.label}</strong>
                <div>{reading.value || "—"}</div>
                {(reading.confidence === "low" || reading.confidence === "unreadable" || !reading.confidence || reading.ambiguous?.length) && (
                  <div className="muted small">{reading.confidence === "unreadable" || !reading.value ? copy.unreadValue : copy.lowValue}</div>
                )}
              </button>
            ))}
          </div>
          <label>{copy.field}</label>
          <select value={fieldPath} onChange={(event) => {
            const next = event.target.value;
            setFieldPath(next);
            setValue(readings.find((reading) => reading.path === next)?.value ?? "");
          }}>
            {readings.map((reading) => <option key={reading.path} value={reading.path}>{reading.label}</option>)}
          </select>
          <label>{copy.corrected}</label>
          <form onSubmit={save}>
            <input value={value} onChange={(event) => setValue(event.target.value)} required />
            <label>{copy.correctionReason}</label>
            <input value={reason} onChange={(event) => setReason(event.target.value)} />
            <div style={{ marginTop: 10 }}>
              <button className="primary" type="submit">{copy.saveCorrection}</button>
            </div>
          </form>
          <label>{copy.page}</label>
          <select value={pageId} onChange={(event) => {
            const nextPage = event.target.value;
            setPageId(nextPage);
            const nextReadings = selected ? readingsFor(selected, lang, detail.documents, detail.pages).filter((reading) => !reading.pageId || reading.pageId === nextPage) : [];
            setFieldPath(nextReadings[0]?.path ?? fieldPath);
            setValue(nextReadings[0]?.value ?? "");
          }}>
            {pages.map((item) => <option key={item.id} value={item.id}>{copy.page} {item.page_number} · {item.read_status === "read" && !pageHasFields(item) ? copy.statusEmpty : item.read_status === "read" ? copy.statusRead : copy.statusPending}</option>)}
          </select>
        </div>
        {pageId && (
          <div className={viewerTab === "document" ? "viewer-doc" : "viewer-doc viewer-hide"}>
            <div className="row">
              <button className="ghost" type="button" onClick={() => setZoom((value) => Math.min(3, value + 0.25))}>{copy.zoomIn}</button>
              <button className="ghost" type="button" onClick={() => setZoom((value) => Math.max(0.5, value - 0.25))}>{copy.zoomOut}</button>
              <button className="ghost" type="button" onClick={() => setTurn((value) => (value + 90) % 360)}>{copy.rotate}</button>
            </div>
            <img className="page-img" style={{ transform: `scale(${zoom}) rotate(${turn}deg)` }} src={`/api/checks/${detail.check.id}/pages/${pageId}`} alt="" />
          </div>
        )}
      </div>
    </details>
  );
}
