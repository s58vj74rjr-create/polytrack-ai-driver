import { PolyMod } from "https://cdn.polymodloader.com/cb/PolyTrackMods/PolyModLoader/0.6.3/PolyTypes.js";

class PolyTrackAIDriverLab extends PolyMod {
    postInit() {
        if (typeof document === "undefined") return;

        const existing = document.getElementById("polytrack-ai-driver-status");
        if (existing) existing.remove();

        const panel = document.createElement("div");
        panel.id = "polytrack-ai-driver-status";
        panel.textContent = "AI DRIVER LAB CONNECTED  |  PRACTICE MODE  |  CONTROLS DISABLED";
        Object.assign(panel.style, {
            position: "fixed",
            top: "12px",
            right: "12px",
            zIndex: "2147483647",
            padding: "9px 12px",
            color: "#ffffff",
            background: "rgba(20, 35, 75, 0.92)",
            border: "1px solid #8ba8ff",
            borderRadius: "6px",
            font: "bold 12px Arial, sans-serif",
            letterSpacing: "0.4px",
            pointerEvents: "none"
        });
        document.body.appendChild(panel);
    }
}

export let polyMod = new PolyTrackAIDriverLab();
