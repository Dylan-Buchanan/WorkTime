import React, { useState } from "react";
import { createPortal } from "react-dom";
import { useAppState } from "../state/AppStateContext";
import { Settings } from "../state/types";
import { useSounds } from "../hooks/useSounds";
import {
    clearAgentApiKey,
    AGENT_PROVIDER_OPTIONS,
    getAgentApiKey,
    getAgentProvider,
    setAgentApiKey,
    setAgentProvider,
    subscribeToAgentApiKey,
    subscribeToAgentProvider,
} from "../lib/agent";
import { DEFAULT_START_OF_DAY, isTimeOfDay } from "../lib/settings";
import { isValidWorkingHours } from "../lib/workingHours";
import { THEME_PREFERENCE_OPTIONS } from "../lib/theme";
import { useThemePreference } from "../hooks/useThemePreference";
import { SOUND_KEYS, type SoundKey } from "../lib/sound";
import { useSoundPreference } from "../hooks/useSoundPreference";
import { Switch } from "./Switch";
import { TimeOfDayInput } from "./TimeOfDayInput";
import { ChevronDown, ChevronRight } from "lucide-react";

const SOUND_LABELS: Record<SoundKey, string> = {
    hover: "Hover",
    pressSide: "Button press",
    startPomodoro: "Pomodoro start",
    pomodoroFinish: "Pomodoro finished",
    breakOver: "Break over",
    completeTask: "Task complete",
};

export const SettingsPanel: React.FC = () => {
    const { state, updateSettings, resetAll } = useAppState();
    const { play } = useSounds();
    const s = state?.settings;
    const [local, setLocal] = useState<Settings | null>(s || null);
    const [showReset, setShowReset] = useState(false);
    const [confirm, setConfirm] = useState("");
    const [agentApiKey, setAgentApiKeyDraft] = useState(() => getAgentApiKey() ?? "");
    const [hasAgentApiKey, setHasAgentApiKey] = useState(() => Boolean(getAgentApiKey()));
    const [agentProvider, setAgentProviderChoice] = useState(() => getAgentProvider());
    const [agentSaveStatus, setAgentSaveStatus] = useState<"success" | "error" | null>(null);
    const [agentSaveMessage, setAgentSaveMessage] = useState("");
    const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
    const toggleSection = (section: string) => setExpandedSections((current) => ({ ...current, [section]: !current[section] }));
    const { preference: themePreference, resolvedTheme, setPreference: setThemePreference } = useThemePreference();
    const { preference: soundPreference, setPreference: setSoundPreference } = useSoundPreference();
    const resolvedThemeLabel = THEME_PREFERENCE_OPTIONS.find((option) => option.id === resolvedTheme)?.label ?? "Dark";
    React.useEffect(() => {
        setLocal(s || null);
    }, [s]);
    React.useEffect(() => subscribeToAgentApiKey((next) => {
        setAgentApiKeyDraft(next ?? "");
        setHasAgentApiKey(Boolean(next));
    }), []);
    React.useEffect(() => subscribeToAgentProvider(setAgentProviderChoice), []);
    const onNumberChange = (k: keyof Pick<Settings, "work_minutes" | "short_break_minutes" | "long_break_minutes" | "segment_length">, v: number) =>
        setLocal((prev) => (prev ? { ...prev, [k]: v } : prev));
    const timesParse = local !== null && isTimeOfDay(local.start_of_day) && isTimeOfDay(local.end_of_day);
    const workingHoursInvalid = timesParse && !isValidWorkingHours(local.start_of_day, local.end_of_day);
    const fields: (keyof Pick<Settings, "work_minutes" | "short_break_minutes" | "long_break_minutes" | "segment_length">)[] = [
        "work_minutes",
        "short_break_minutes",
        "long_break_minutes",
        "segment_length",
    ];
    return (
        <div className="space-y-3 relative">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">
                Settings
            </h3>
            {/* Appearance and sound are Surface-local: they stay operable while synced-data editing is locked. */}
            <section data-surface-local className="pointer-events-auto rounded-md border border-neutral-800 bg-neutral-900/30">
                <button type="button" aria-expanded={Boolean(expandedSections.appearance)} aria-controls="settings-appearance-content" onClick={() => toggleSection("appearance")} className="flex w-full items-center gap-2 px-2 py-2 text-left text-[11px] font-medium text-neutral-300 hover:bg-neutral-800/40">
                    {expandedSections.appearance ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    <span>Appearance</span>
                </button>
                <div id="settings-appearance-content" hidden={!expandedSections.appearance} className="space-y-2 p-2">
                    <p className="text-[10px] text-neutral-500 leading-relaxed">
                        Stored only in this browser or Tauri webview. System follows your device setting and updates live.
                    </p>
                    <fieldset className="grid grid-cols-3 gap-1 rounded border border-neutral-700 bg-neutral-950/40 p-1">
                        <legend className="sr-only">Theme</legend>
                        {THEME_PREFERENCE_OPTIONS.map((option) => (
                            <label
                                key={option.id}
                                className={`flex cursor-pointer items-center justify-center rounded px-2 py-1.5 text-[10px] font-medium transition-colors focus-within:ring-1 focus-within:ring-indigo-400 ${themePreference === option.id ? "bg-indigo-600 text-white" : "text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"}`}
                            >
                                <input
                                    type="radio"
                                    name="theme-preference"
                                    value={option.id}
                                    checked={themePreference === option.id}
                                    onChange={() => { setThemePreference(option.id); play("pressSide"); }}
                                    className="sr-only"
                                />
                                {option.label}
                            </label>
                        ))}
                    </fieldset>
                    <p role="status" aria-live="polite" className="text-[10px] text-neutral-500">
                        Current theme: {resolvedThemeLabel}{themePreference === "system" ? " (system)" : ""}
                    </p>
                </div>
            </section>
            <section data-surface-local className="pointer-events-auto rounded-md border border-neutral-800 bg-neutral-900/30">
                <button type="button" aria-expanded={Boolean(expandedSections.sound)} aria-controls="settings-sound-content" onClick={() => toggleSection("sound")} className="flex w-full items-center gap-2 px-2 py-2 text-left text-[11px] font-medium text-neutral-300 hover:bg-neutral-800/40">
                    {expandedSections.sound ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    <span>Sound</span>
                </button>
                <div id="settings-sound-content" hidden={!expandedSections.sound} className="space-y-2 p-2">
                    <Switch
                        label="All sounds"
                        checked={soundPreference.master}
                        onChange={(master) => {
                            setSoundPreference({ ...soundPreference, master });
                            if (master) play("pressSide");
                        }}
                    />
                    <div className={soundPreference.master ? undefined : "opacity-75"}>
                        {SOUND_KEYS.map((key) => (
                            <Switch
                                key={key}
                                label={SOUND_LABELS[key]}
                                checked={soundPreference.enabled[key]}
                                onChange={(enabled) => {
                                    setSoundPreference({
                                        ...soundPreference,
                                        enabled: { ...soundPreference.enabled, [key]: enabled },
                                    });
                                    if (enabled && soundPreference.master) play(key);
                                }}
                            />
                        ))}
                    </div>
                </div>
            </section>
            <section className="rounded-md border border-neutral-800 bg-neutral-900/30">
                <button type="button" aria-expanded={Boolean(expandedSections.base)} aria-controls="settings-base-content" onClick={() => toggleSection("base")} className="flex w-full items-center gap-2 px-2 py-2 text-left text-[11px] font-medium text-neutral-300 hover:bg-neutral-800/40">
                    {expandedSections.base ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    <span>Base settings</span>
                </button>
                <div id="settings-base-content" hidden={!expandedSections.base} className="grid grid-cols-2 gap-3 p-2">
                    {local ? <>
                    {fields.map((key) => (
                        <label
                            key={key}
                            className="flex flex-col gap-1 text-[10px] font-medium text-neutral-400"
                        >
                            <span>{key.replace(/_/g, " ")}</span>
                            <input
                                type="number"
                                min={1}
                                value={local[key]}
                                onChange={(e) =>
                                    onNumberChange(key, Number(e.target.value))
                                }
                                className="bg-neutral-800/60 border border-neutral-700 rounded px-2 py-1.5 sm:py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500"
                            />
                        </label>
                    ))}
                    </> : <div className="col-span-2 text-[11px] text-neutral-500 py-4">Loading…</div>}
                </div>
            </section>
            <section className="rounded-md border border-neutral-800 bg-neutral-900/30">
                <button type="button" aria-expanded={Boolean(expandedSections.day)} aria-controls="settings-day-content" onClick={() => toggleSection("day")} className="flex w-full items-center gap-2 px-2 py-2 text-left text-[11px] font-medium text-neutral-300 hover:bg-neutral-800/40">
                    {expandedSections.day ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    <span>Day hour settings</span>
                </button>
                <div id="settings-day-content" hidden={!expandedSections.day} className="grid grid-cols-2 gap-3 p-2">
                    {local ? <>
                    <TimeOfDayInput
                        id="start-of-day"
                        label="Start of day"
                        value={local.start_of_day}
                        fallbackValue={DEFAULT_START_OF_DAY}
                        onChange={(startOfDay) => setLocal((previous) => previous ? { ...previous, start_of_day: startOfDay } : previous)}
                    />
                    <TimeOfDayInput
                        id="end-of-day"
                        label="End of day"
                        value={local.end_of_day}
                        onChange={(endOfDay) => setLocal((previous) => previous ? { ...previous, end_of_day: endOfDay } : previous)}
                    />
                    <p className="col-span-2 text-[10px] text-neutral-500">
                        Pet schedule occurrences reset at Start of day and stop at End of day (10:00 PM by default). Items outside that window are hidden. End of day must be after Start of day; 12:00 AM means midnight at the end of the day.
                    </p>
                    </> : <div className="col-span-2 text-[11px] text-neutral-500 py-4">Loading…</div>}
                </div>
            </section>
            <section className="rounded-md border border-neutral-800 bg-neutral-900/30">
                <button type="button" aria-expanded={Boolean(expandedSections.agent)} aria-controls="settings-agent-content" onClick={() => toggleSection("agent")} className="flex w-full items-center gap-2 px-2 py-2 text-left text-[11px] font-medium text-neutral-300 hover:bg-neutral-800/40">
                    {expandedSections.agent ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    <span>Agent API key</span>
                </button>
                <div id="settings-agent-content" hidden={!expandedSections.agent} className="space-y-2 p-2">
                <div>
                    <p className="text-[10px] text-neutral-500 leading-relaxed">
                        Stored only in this browser or Tauri webview. Enter it once per surface.
                    </p>
                </div>
                <label className="sr-only" htmlFor="agent-api-key">
                    Agent API key
                </label>
                <label className="flex flex-col gap-1 text-[10px] font-medium text-neutral-400" htmlFor="agent-provider">
                    <span>Provider</span>
                    <select
                        id="agent-provider"
                        value={agentProvider}
                        onChange={(event) => {
                            setAgentProviderChoice(event.target.value as typeof agentProvider);
                            setAgentSaveStatus(null);
                        }}
                        className="bg-neutral-800/60 border border-neutral-700 rounded px-2 py-1.5 sm:py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    >
                        {AGENT_PROVIDER_OPTIONS.map((provider) => (
                            <option key={provider.id} value={provider.id}>{provider.label}</option>
                        ))}
                    </select>
                    <span className="font-normal text-neutral-600">
                        {AGENT_PROVIDER_OPTIONS.find((provider) => provider.id === agentProvider)?.baseUrl}
                    </span>
                </label>
                <input
                    id="agent-api-key"
                    type="password"
                    autoComplete="off"
                    value={agentApiKey}
                    onChange={(event) => { setAgentApiKeyDraft(event.target.value); setAgentSaveStatus(null); }}
                    placeholder="sk-…"
                    className="w-full bg-neutral-800/60 border border-neutral-700 rounded px-2 py-1.5 sm:py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
                <div className="flex gap-2">
                    <button type="button" onMouseEnter={() => play("hover")} onClick={() => {
                        try {
                            setAgentProvider(agentProvider); setAgentApiKey(agentApiKey); setAgentSaveStatus("success");
                            setAgentSaveMessage("API key saved locally for the selected provider."); play("pressSide");
                        } catch {
                            setAgentSaveStatus("error"); setAgentSaveMessage("Unable to save the API key locally. Check browser storage permissions and try again.");
                        }
                    }} className="flex-1 px-2 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-[11px] font-medium text-white">Save API key</button>
                    <button type="button" disabled={!hasAgentApiKey} onMouseEnter={() => hasAgentApiKey && play("hover")} onClick={() => {
                        try {
                            clearAgentApiKey(); setAgentSaveStatus("success"); setAgentSaveMessage("API key cleared from this surface."); play("pressSide");
                        } catch {
                            setAgentSaveStatus("error"); setAgentSaveMessage("Unable to clear the API key from local storage. Try again.");
                        }
                    }} className="px-2 py-1.5 rounded border border-neutral-700 bg-neutral-800/60 hover:bg-neutral-800 text-[11px] text-neutral-300 disabled:opacity-40 disabled:cursor-not-allowed">Clear</button>
                </div>
                {agentSaveStatus && <p role="status" aria-live="polite" className={agentSaveStatus === "success" ? "text-[10px] text-emerald-400" : "text-[10px] text-red-400"}>{agentSaveMessage}</p>}
                </div>
            </section>
            {workingHoursInvalid && (
                <p id="working-hours-error" role="alert" className="text-[10px] text-red-400">
                    Working hours must end after they start.
                </p>
            )}
            {local && (
                <button
                    disabled={!timesParse || workingHoursInvalid}
                    aria-describedby={workingHoursInvalid ? "working-hours-error" : undefined}
                    onMouseEnter={() => play("hover")}
                    onClick={() => { updateSettings(local); play("pressSide"); }}
                    className="w-full mt-2 px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50 text-[11px] font-medium tracking-wide text-white"
                >Save</button>
            )}
            <div className="pt-1 border-t border-neutral-800" />
            <button
                type="button"
                onMouseEnter={() => play("hover")}
                onClick={() => {
                    play("pressSide");
                    setShowReset(true);
                }}
                className="w-full px-3 py-1.5 rounded bg-neutral-800/60 hover:bg-neutral-800 border border-neutral-700 text-[11px] text-red-400 font-medium tracking-wide"
            >
                Reset All Data
            </button>
            {/*
             * Portalled to <body>: SettingsPanel is mounted inside the desktop
             * sidebar (<aside> in App.tsx), whose `backdrop-blur-sm` makes it the
             * containing block for `position: fixed` descendants. Without the
             * portal the overlay would resolve `inset-0` against the 288px
             * column instead of the viewport. SyncControls uses the same escape.
             */}
            {showReset && createPortal(
                <div
                    className="fixed inset-0 z-40 flex items-center justify-center"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="confirm-data-reset-title"
                    data-testid="reset-confirm-overlay"
                >
                    <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" data-testid="reset-confirm-scrim" />
                    <div className="relative w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-neutral-700 bg-neutral-900/95 p-4 shadow-xl space-y-3 text-[11px]">
                        <h4 id="confirm-data-reset-title" className="text-neutral-200 font-semibold text-xs">
                            Confirm Data Reset
                        </h4>
                        <p className="text-neutral-400 leading-relaxed">
                            This will delete all timer tasks, logs, settings and
                            timer state. Your projects and estimates will be
                            kept. Type{" "}
                            <span className="text-red-400 font-semibold">
                                yes
                            </span>{" "}
                            to enable the delete button.
                        </p>
                        <input
                            autoFocus
                            value={confirm}
                            onChange={(e) => setConfirm(e.target.value)}
                            placeholder="type yes to confirm"
                            className="w-full bg-neutral-800/60 border border-neutral-700 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-red-500 placeholder:text-neutral-600"
                        />
                        <div className="flex gap-2 pt-1">
                            <button
                                type="button"
                                onMouseEnter={() => play("hover")}
                                onClick={() => {
                                    play("pressSide");
                                    setShowReset(false);
                                    setConfirm("");
                                }}
                                className="flex-1 px-2 py-1 rounded bg-neutral-700 hover:bg-neutral-600 text-neutral-200"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={
                                    confirm.trim().toLowerCase() !== "yes"
                                }
                                onMouseEnter={() =>
                                    confirm.trim().toLowerCase() === "yes" &&
                                    play("hover")
                                }
                                onClick={async () => {
                                    if (confirm.trim().toLowerCase() !== "yes")
                                        return;
                                    play("pressSide");
                                    await resetAll();
                                    setShowReset(false);
                                    setConfirm("");
                                }}
                                className={`flex-1 px-2 py-1 rounded font-semibold border transition-colors ${
                                    confirm.trim().toLowerCase() === "yes"
                                        ? "bg-red-600 hover:bg-red-500 active:bg-red-700 border-red-500 text-white"
                                        : "bg-neutral-800 border-neutral-700 opacity-40 cursor-not-allowed text-neutral-500"
                                }`}
                            >
                                Delete Data
                            </button>
                        </div>
                    </div>
                </div>,
                document.body,
            )}
        </div>
    );
};
