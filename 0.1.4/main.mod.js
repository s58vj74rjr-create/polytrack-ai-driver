import { PolyMod } from "https://cdn.polymodloader.com/cb/PolyTrackMods/PolyModLoader/0.6.3/PolyTypes.js";

const STORAGE_KEY = "polytrack-ai-driver-recordings-v014";
const TRACKED_KEYS = new Set(["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", " "]);

class PolyTrackAIDriverLab extends PolyMod {
    constructor() {
        super();
        this.recording = false;
        this.startedAt = 0;
        this.events = [];
        this.sessions = this.loadSessions();
        this.panel = null;
        this.handleKeyDown = (event) => this.recordKey(event, "down");
        this.handleKeyUp = (event) => this.recordKey(event, "up");
        this.postInit = () => this.mountPanel();
        this.onGameLoad = () => this.mountPanel();
    }

    loadSessions() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
            return Array.isArray(saved) ? saved : [];
        } catch {
            return [];
        }
    }

    saveSessions() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this.sessions));
        } catch (error) {
            console.warn("[AI Driver Lab] Could not save practice recordings:", error);
            this.setStatus("Storage unavailable — export your session");
        }
    }

    recordKey(event, action) {
        if (!this.recording || !TRACKED_KEYS.has(String(event.key).toLowerCase())) return;
        if (action === "down" && event.repeat) return;
        this.events.push({
            t: Math.round(performance.now() - this.startedAt),
            key: String(event.key).toLowerCase(),
            action
        });
        this.updateStats();
    }

    mountPanel() {
        if (typeof document === "undefined" || !document.body) return;
        if (document.getElementById("polytrack-ai-driver-panel")) {
            this.panel = document.getElementById("polytrack-ai-driver-panel");
            return;
        }

        const panel = document.createElement("section");
        panel.id = "polytrack-ai-driver-panel";
        Object.assign(panel.style, {
            position: "fixed",
            top: "12px",
            right: "12px",
            zIndex: "2147483647",
            width: "min(320px, calc(100vw - 28px))",
            padding: "14px",
            color: "#f5f7ff",
            background: "rgba(15, 28, 65, .96)",
            border: "2px solid #91b5ff",
            borderRadius: "10px",
            boxShadow: "0 4px 18px rgba(0,0,0,.45)",
            font: "13px/1.45 Arial, sans-serif",
            pointerEvents: "auto"
        });

        const heading = document.createElement("div");
        heading.textContent = "AI DRIVER LAB 0.1.4";
        heading.style.cssText = "font-weight:800;font-size:15px;margin-bottom:4px";
        const status = document.createElement("div");
        status.id = "polytrack-ai-driver-status";
        status.textContent = "Ready — practice recorder idle";
        status.style.cssText = "color:#bcd0ff;margin-bottom:10px";
        const note = document.createElement("div");
        note.textContent = "Records your keyboard inputs only. It does not steer for you or submit times.";
        note.style.cssText = "color:#d4dcf5;font-size:11px;margin-bottom:10px";

        const stats = document.createElement("div");
        stats.id = "polytrack-ai-driver-stats";
        stats.textContent = "0 input events · 0 saved sessions";
        stats.style.cssText = "margin-bottom:10px;font-variant-numeric:tabular-nums";

        const buttons = document.createElement("div");
        buttons.style.cssText = "display:flex;flex-wrap:wrap;gap:6px";
        const makeButton = (label, action, color) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = label;
            button.style.cssText = `border:0;border-radius:6px;padding:8px 10px;background:${color};color:white;font-weight:700;cursor:pointer`;
            button.addEventListener("click", action);
            buttons.appendChild(button);
            return button;
        };

        makeButton("Start recording", () => this.startRecording(), "#236b48");
        makeButton("Stop & save", () => this.stopRecording(), "#8a4a28");
        makeButton("Export JSON", () => this.exportData(), "#344f91");
        makeButton("Hide", () => { panel.style.display = "none"; }, "#48516a");

        panel.append(heading, status, note, stats, buttons);
        document.body.appendChild(panel);
        this.panel = panel;
        this.updateStats();
    }

    setStatus(message) {
        const status = document.getElementById("polytrack-ai-driver-status");
        if (status) status.textContent = message;
    }

    updateStats() {
        const stats = document.getElementById("polytrack-ai-driver-stats");
        if (stats) stats.textContent = `${this.events.length} input events · ${this.sessions.length} saved sessions`;
    }

    startRecording() {
        if (this.recording) return;
        this.events = [];
        this.startedAt = performance.now();
        this.recording = true;
        window.addEventListener("keydown", this.handleKeyDown, true);
        window.addEventListener("keyup", this.handleKeyUp, true);
        this.setStatus("Recording your driving inputs…");
        this.updateStats();
    }

    stopRecording() {
        if (!this.recording) {
            this.setStatus("Recorder is idle");
            return;
        }
        this.recording = false;
        window.removeEventListener("keydown", this.handleKeyDown, true);
        window.removeEventListener("keyup", this.handleKeyUp, true);
        const durationMs = Math.round(performance.now() - this.startedAt);
        if (this.events.length) {
            this.sessions.push({
                createdAt: new Date().toISOString(),
                durationMs,
                eventCount: this.events.length,
                events: this.events
            });
            this.saveSessions();
            this.setStatus(`Saved session ${this.sessions.length} (${this.events.length} input events)`);
        } else {
            this.setStatus("No tracked key inputs recorded");
        }
        this.events = [];
        this.updateStats();
    }

    exportData() {
        const payload = {
            app: "PolyTrack AI Driver Lab",
            version: "0.1.4",
            dataType: "keyboard-input-recordings",
            sessions: this.sessions
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "polytrack-practice-recordings.json";
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        this.setStatus("Exported saved practice recordings");
    }
}

export let polyMod = new PolyTrackAIDriverLab();
