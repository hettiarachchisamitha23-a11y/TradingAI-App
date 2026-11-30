const DB_NAME = "tradingai-local";
const DB_VERSION = 1;
const DEFAULT_BALANCE = 10000;
const $ = (id) => document.getElementById(id);
function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("IndexedDB non disponibile"));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "key" });
      if (!db.objectStoreNames.contains("trades")) db.createObjectStore("trades", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function readValue(storeName, key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName, "readonly").objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function saveValue(storeName, value) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function render() {
  const saved = await readValue("settings", "startingBalance");
  const balance = Number(saved?.value ?? DEFAULT_BALANCE);
  $("balance").textContent = euro(balance);
  $("starting-balance").value = String(balance);
  $("pnl").textContent = euro(0);
  $("trade-count").textContent = "0";
}
async function checkBackend() {
  const status = $("connection-status");
  try {
    const response = await fetch("https://tradingai-api.hettiarachchisamitha23.workers.dev/health", {
      method: "GET",
      cache: "no-store"
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = await response.json();
    if (data.app !== "TradingAI" || data.status !== "online") {
      throw new Error("Risposta backend non valida");
    }
    status.textContent = "Backend online · Dati di mercato non collegati";
  } catch (error) {
    status.textContent = "Backend non raggiungibile · Dati di mercato non collegati";
    console.warn("TradingAI backend:", error);
  }
}
function euro(value) {
  return new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" }).format(value);
}
$("save-settings").addEventListener("click", async () => {
  const amount = Number($("starting-balance").value);
  if (!Number.isFinite(amount) || amount < 100) {
    $("save-message").textContent = "Inserisci un importo valido (minimo 100 €).";
    return;
  }
  try {
    await saveValue("settings", { key: "startingBalance", value: amount });
    await render();
    $("save-message").textContent = "Capitale virtuale salvato su questo iPhone/browser.";
  } catch (error) {
    $("save-message").textContent = "Impossibile salvare i dati: " + error.message;
  }
});
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((error) => console.warn("Service worker:", error));
  });
}
checkBackend();
render().catch((error) => {
  $("connection-status").textContent = "Archivio locale non disponibile";
  console.error(error);
});