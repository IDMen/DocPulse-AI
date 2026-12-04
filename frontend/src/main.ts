import { bootstrapApplication } from "@angular/platform-browser";
import { provideHttpClient, withInterceptors } from "@angular/common/http";
import { apiUrl, demoEnabled } from "./app/api-origin";
import { provideRouter, withComponentInputBinding, type CanDeactivateFn } from "@angular/router";
import { AppComponent } from "./app/app.component";
import { DashboardComponent } from "./app/dashboard.component";
import { UpcomingComponent } from "./app/upcoming.component";
import { LibraryComponent } from "./app/documents/library.component";
import { ImportComponent } from "./app/documents/import.component";
import { StudioComponent } from "./app/studio/studio.component";
import { AgentsComponent } from "./app/analysis/agents.component";
import { VerificationComponent } from "./app/analysis/verification.component";
import { TwinComponent } from "./app/twin/twin.component";
import { GraphComponent } from "./app/twin/graph.component";

const leaveStudio: CanDeactivateFn<StudioComponent> = (studio) => studio.canLeave();
async function start() {
  if (demoEnabled()) {
    try {
      const status = await fetch(apiUrl("/api/access"), { credentials: "include" });
      const data = await status.json();
      if (!data.authorized) await requestAccess();
      else if (data.token) sessionStorage.setItem("docpulse_session", data.token);
    } catch { await requestAccess(); }
  }
  await bootstrapApplication(AppComponent, {
  providers: [
    provideHttpClient(withInterceptors([(req, next) => next(req.url.startsWith("/api/") ? req.clone({ url: apiUrl(req.url), withCredentials: true }) : req)])),
    provideRouter([
      { path: "", pathMatch: "full", redirectTo: "dashboard" },
      { path: "dashboard", component: DashboardComponent },
      { path: "documents", component: LibraryComponent, title: "Documents · DocPulse AI" },
      { path: "documents/import", component: ImportComponent, title: "Import · DocPulse AI" },
      { path: "studio", component: StudioComponent, title: "Document Studio · DocPulse AI" },
      { path: "studio/:id", component: StudioComponent, canDeactivate: [leaveStudio], title: "Document Studio · DocPulse AI" },
      { path: "agents", component: AgentsComponent, title: "AI Agents · DocPulse AI" },
      { path: "verification", component: VerificationComponent, title: "Verification Center · DocPulse AI" },
      { path: "digital-twin", component: TwinComponent, title: "Digital Twin · DocPulse AI" },
      { path: "knowledge-graph", component: GraphComponent, title: "Knowledge Graph · DocPulse AI" },
      ...[
        "history",
        "settings",
      ].map((path) => ({ path, component: UpcomingComponent })),
      { path: "**", redirectTo: "dashboard" },
    ], withComponentInputBinding()),
  ],
  });
}
function requestAccess(): Promise<void> {
  return new Promise((resolve) => {
    document.body.innerHTML = `<main style="min-height:100vh;display:grid;place-items:center;background:#0c0e17;color:white;font:16px system-ui"><form style="display:grid;gap:1rem;width:min(90vw,360px)"><h1>DocPulse AI demo</h1><label>Access key<input name="key" type="password" required autocomplete="current-password" style="display:block;width:100%;padding:.8rem;margin-top:.5rem"></label><button style="padding:.8rem;cursor:pointer">Enter workspace</button><p role="alert"></p></form></main>`;
    const form = document.querySelector("form")!;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const key = (form.elements.namedItem("key") as HTMLInputElement).value;
      try {
        const response = await fetch(apiUrl("/api/access"), { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
        if (!response.ok) throw new Error("Access key rejected.");
        const data = await response.json();
        sessionStorage.setItem("docpulse_session", data.token);
        document.body.innerHTML = "<app-root></app-root>";
        resolve();
      } catch { form.querySelector("p")!.textContent = "Access failed. Check the key and try again."; }
    });
  });
}
void start().catch(() => {
  document.body.textContent = "Unable to start DocPulse AI. Please reload.";
});
