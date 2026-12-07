import { PolyMod } from "https://cdn.polymodloader.com/cb/PolyTrackMods/PolyModLoader/0.6.3/PolyTypes.js";

class PolyTrackAIDriverLab extends PolyMod {
    constructor() {
        super();
        this.postInit = () => this.showStatus();
        this.onGameLoad = () => this.showStatus();
    }

    showStatus() {
        if (typeof document === "undefined" || !document.body) return;
        let panel = document.getElementById("polytrack-ai-driver-status");
        if (!panel) {
            panel = document.createElement("div");
            panel.id = "polytrack-ai-driver-status";
            Object.assign(panel.style, {
                position: "fixed",
                top: "12px",
                right: "12px",
                zIndex: "2147483647",
                padding: "10px 14px",
                color: "#ffffff",
                background: "#14234f",
                border: "2px solid #a8c2ff",
                borderRadius: "7px",
                font: "bold 14px Arial, sans-serif",
                boxShadow: "0 2px 12px rgba(0,0,0,.55)",
                pointerEvents: "none"
            });
            document.body.appendChild(panel);
        }
        panel.textContent = "AI DRIVER LAB 0.1.3 — MOD ACTIVE — PRACTICE ONLY";
    }
}

export let polyMod = new PolyTrackAIDriverLab();
