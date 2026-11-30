const DB_NAME = "tradingai-local";
const DB_VERSION = 1;
const DEFAULT_BALANCE = 10000;
const API_BASE = "https://tradingai-api.hettiarachchisamitha23.workers.dev";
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
function euro(value) {
  return new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR", maximumFractionDigits: value < 1 ? 4 : 2 }).format(value);
}
async function loadMarket() {
  const status = $("connection-status");
  const marketStatus = $("market-status");
  try {
    const response = await fetch(API_BASE + "/market", { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const payload = await response.json();
    if (!Array.isArray(payload.data)) throw new Error("Formato dati non valido");
    const rows = { "BTC/EUR": "btc", "ETH/EUR": "eth", "SOL/EUR": "sol" };
    let count = 0;
    for (const ticker of payload.data) {
      const key = rows[ticker.symbol];
      if (!key || !ticker.last_price) continue;
      $(`price-${key}`).textContent = euro(Number(ticker.last_price));
      const absoluteChange = Number(ticker.price_change_24h);
      const previousPrice = Number(ticker.last_price) - absoluteChange;
      const change = Number.isFinite(absoluteChange) && previousPrice > 0 ? (absoluteChange / previousPrice) * 100 : NaN;
      $(`change-${key}`).textContent = Number.isFinite(change) ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}% 24h` : "Prezzo aggiornato";
      count++;
    }
    if (count !== 3) throw new Error("Uno o più ticker non disponibili");
    const time = payload.metadata?.timestamp ? new Date(payload.metadata.timestamp) : new Date();
    $("market-updated").textContent = "Ultimo aggiornamento: " + time.toLocaleTimeString("it-IT");
    marketStatus.textContent = "Feed Revolut X collegato";
    status.textContent = "Backend online · Mercato collegato";
  } catch (error) {
    marketStatus.textContent = "Feed di mercato non disponibile";
    status.textContent = "Backend online · Dati di mercato non disponibili";
    $("market-updated").textContent = "Nessun prezzo mostrato: riproveremo automaticamente.";
    console.warn("TradingAI market:", error);
  }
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
render().catch((error) => {
  $("connection-status").textContent = "Archivio locale non disponibile";
  console.error(error);
});
loadMarket();
setInterval(loadMarket, 30000);
