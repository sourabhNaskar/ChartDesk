// Ask the server for a backup copy when a ChartDesk window is closed, hidden or left.
// Best effort: a browser may drop it while closing, so the server also copies at Stop and at start.
import { storeHeaders } from "./access.js";
function copy(){
  try{ fetch("/api/backup/close", { method: "POST", keepalive: true, headers: storeHeaders }).catch(() => {}); }catch{}
}
addEventListener("pagehide", copy);
document.addEventListener("visibilitychange", () => { if(document.visibilityState === "hidden") copy(); });
