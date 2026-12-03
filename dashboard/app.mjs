import { parseLoops } from "./loops.mjs";
import { blockTag, formatAmount, minOut, networks, pair, parseAmount, quote, rpc, shortfallBps, tokenDecimals } from "./quote.mjs";

const $ = (id) => document.getElementById(id);
const chains = ["base", "uni"];
const lasnaExplorer = "https://lasna.reactscan.net/tx/";
const copied = (trade, chain) => trade[chain + "Status"] === "copied";
const split = (trade) => chains.some((chain, index) =>
  copied(trade, chain) && trade[chains[1 - index] + "Reason"] === "price fence");
const gated = (trade) => chains.some((chain) => trade[chain + "Reason"] === "entry gate");
const signed = (bps) => `${bps > 0 ? "+" : ""}${Number(bps).toFixed(1)} bps`;
const shortHash = (hash) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;
const titleCase = (value) => value[0].toUpperCase() + value.slice(1);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function link(url, label) {
  const node = el("a", "", label);
  node.href = url;
  node.target = "_blank";
  node.rel = "noreferrer";
  return node;
}

function read(path, type) {
  return fetch(path).then((response) => {
    if (!response.ok) throw new Error(`Could not load ${path}`);
    return response[type]();
  });
}

let trades;
let deployments;
let replay;
let selected;
let filter = "all";
let visible = 18;
let paperRun = 0;
let paperQuotes = null;
let successful;

function result(trade) {
  if (split(trade)) return ["Split fill", "skipped"];
  if (gated(trade)) return ["Entry gated", "skipped"];
  const fills = chains.filter((chain) => copied(trade, chain)).length;
  if (fills === 2) return ["Both filled", "filled"];
  if (fills === 1) return ["One fill", "filled"];
  return ["No fills", ""];
}

function renderMetrics() {
  const values = [
    [trades.length, "Leader trades"],
    [chains.reduce((total, chain) => total + successful[chain].length, 0), "Executed copies"],
    [trades.reduce((total, trade) => total + chains.filter((chain) => trade[chain + "Reason"] === "price fence").length, 0), "Price-fence skips"],
    [trades.filter(split).length, "One fill, one price refusal"],
  ];
  $("metrics").replaceChildren(...values.map(([value, label]) => {
    const metric = el("div", "metric");
    metric.append(el("strong", "", value), el("span", "", label));
    return metric;
  }));
}

function renderTrades() {
  const query = $("search").value.trim().toLowerCase();
  const results = trades.filter((trade) => {
    if (filter === "split" && !split(trade)) return false;
    if (filter === "gate" && !gated(trade)) return false;
    return !query || trade.seq === query.replace(/^#/, "") || trade.originTx.toLowerCase().includes(query);
  });
  const newest = results.toReversed();
  const ordered = results.includes(selected) ? [selected, ...newest.filter((trade) => trade !== selected)] : newest;
  const rows = ordered.slice(0, visible).map((trade) => {
    const row = el("button", "trade-row");
    const [label, tone] = result(trade);
    row.type = "button";
    row.setAttribute("aria-current", String(selected === trade));
    row.append(
      el("strong", "", `#${trade.seq} ${titleCase(trade.side)} ${trade.asset}`),
      el("span", "secondary", shortHash(trade.originTx)),
      el("span", `badge ${tone}`, label),
    );
    row.addEventListener("click", () => {
      select(trade);
      $("trade-list").querySelector('[aria-current="true"]')?.focus({ preventScroll: true });
    });
    return row;
  });
  $("trade-list").replaceChildren(...(rows.length ? rows : [el("p", "empty", "No matching trades.")]));
  $("more").hidden = results.length <= visible;
}

function vaultCard(trade, chain) {
  const node = el("div", "chain-card");
  const status = trade[chain + "Status"];
  const reason = trade[chain + "Reason"];
  const isFill = copied(trade, chain);
  const label = status === "missing" ? "Callback missing"
    : isFill ? "Filled"
    : status === "not sent" ? "Request withheld"
    : "Vault skipped";
  node.append(el("h3", "", networks[chain].label), el("span", `badge ${isFill ? "filled" : "skipped"}`, label));
  const latency = chain === "base" ? trade.baseLatencyMs : trade.uniLatencyS;
  if (latency !== "") {
    const seconds = chain === "base" ? Number(latency) / 1000 : Number(latency);
    node.append(el("div", "latency", `${seconds.toFixed(chain === "base" ? 2 : 1)} s`));
    node.append(el("p", "secondary", chain === "base" ? `${trade.baseBlocks} blocks after the origin` : "From the origin block, approximately"));
  }
  if (isFill) {
    const [, , inSymbol, outSymbol] = pair(trade, deployments[chain]);
    node.append(el("p", "", `${formatAmount(trade[chain + "AmountIn"], inSymbol)} → ${formatAmount(trade[chain + "AmountOut"], outSymbol)}`));
    if (trade[chain + "ShortfallBps"] !== "") node.append(el("p", "secondary", `${signed(trade[chain + "ShortfallBps"])} vs leader fill`));
  } else if (reason) {
    node.append(el("p", "secondary", titleCase(reason)));
  }
  if (trade[chain + "Tx"]) node.append(link(networks[chain].explorer + trade[chain + "Tx"], "View vault receipt"));
  return node;
}

function renderSelected() {
  const trade = selected;
  const [, , inSymbol, outSymbol] = pair(trade, deployments.base);
  $("trade-label").textContent = `TRADE #${trade.seq}`;
  $("trade-title").textContent = `${titleCase(trade.side)} ${trade.asset}`;
  $("trade-date").textContent = `${formatAmount(trade.leaderSold, inSymbol)} → ${formatAmount(trade.leaderBought, outSymbol)}`;
  const [label, tone] = result(trade);
  $("trade-result").textContent = label;
  $("trade-result").className = `badge ${tone}`;
  const origin = link(networks.base.explorer + trade.originTx, "Leader swap · Base Sepolia");
  const reaction = link(lasnaExplorer + trade.reactiveTx, "Reactive transaction · Lasna");
  origin.append(el("small", "", shortHash(trade.originTx)));
  reaction.append(el("small", "", shortHash(trade.reactiveTx)));
  $("flow").replaceChildren(origin, reaction);
  $("vaults").replaceChildren(...chains.map((chain) => vaultCard(trade, chain)));
  $("paper-symbol").textContent = inSymbol;
  $("paper-amount").value = inSymbol === "cUSDC" ? "100" : inSymbol === "cWETH" ? "0.05" : "100";
  $("paper-results").textContent = "";
  $("quote-button").disabled = false;
}

function renderFence() {
  const bps = Number($("fence").value);
  $("fence-value").textContent = `${bps} bps`;
  $("screen").replaceChildren(...chains.map((chain) => {
    const fills = successful[chain];
    const passed = fills.filter((trade) => {
      const threshold = minOut(BigInt(trade[chain + "AmountIn"]), trade, bps);
      return threshold > 0n && BigInt(trade[chain + "AmountOut"]) >= threshold;
    }).length;
    const group = el("div");
    const line = el("div", "screen-line");
    line.append(el("strong", "", networks[chain].label), el("span", "", `${passed} of ${fills.length} pass`));
    const meter = el("div", "meter");
    meter.setAttribute("aria-hidden", "true");
    const progress = el("div");
    progress.style.width = `${100 * passed / fills.length}%`;
    meter.append(progress);
    group.append(line, meter);
    return group;
  }));
  renderPaper();
}

function renderPaper() {
  if (!paperQuotes) return;
  const { amount, trade, received } = paperQuotes;
  const bps = Number($("fence").value);
  const threshold = minOut(amount, trade, bps);
  const [, , , outSymbol] = pair(trade, deployments.base);
  $("paper-results").replaceChildren(...received.map((result, index) => {
    const node = el("div", "quote-box");
    node.append(el("strong", "", networks[chains[index]].label));
    if (result.status !== "fulfilled") {
      node.append(el("p", "secondary", "Pool quote unavailable. Try again."));
      return node;
    }
    const { output, height } = result.value;
    const allows = threshold > 0n && output >= threshold;
    node.append(el("p", "", `${formatAmount(output, outSymbol)} · ${signed(shortfallBps(amount, output, trade))} vs leader`));
    node.append(el("p", allows ? "badge filled" : "badge skipped", allows ? "Inside fence" : threshold === 0n ? "Below guarded size" : "Outside fence"));
    node.append(el("p", "secondary", `Block ${height.toLocaleString()} · Minimum ${formatAmount(threshold, outSymbol)}`));
    return node;
  }));
}

async function paperFollow(event) {
  event.preventDefault();
  const ticket = ++paperRun;
  paperQuotes = null;
  const trade = selected;
  const [, , symbol] = pair(trade, deployments.base);
  let amount;
  try {
    amount = parseAmount($("paper-amount").value, tokenDecimals[symbol]);
  } catch (error) {
    $("paper-results").textContent = error.message;
    return;
  }
  $("quote-button").disabled = true;
  $("paper-results").textContent = "Quoting Base and Unichain…";
  const received = await Promise.allSettled(chains.map(async (chain) => {
    const network = networks[chain];
    const [tokenIn, tokenOut] = pair(trade, deployments[chain]);
    const from = async (url) => {
      const height = BigInt(await rpc(url, "eth_blockNumber", []));
      const output = await quote({ network, tokenIn, tokenOut, amount, block: blockTag(height), url });
      return { height, output };
    };
    return from(network.rpc).catch(() => from(network.archive));
  }));
  if (ticket !== paperRun) return;
  paperQuotes = { amount, trade, received };
  $("quote-button").disabled = false;
  renderPaper();
}

function renderReplaySummary() {
  if (!replay) return;
  $("delay-summary").replaceChildren(...chains.map((chain) => {
    const cohort = replay.records.filter((entry) => entry.chain === chain);
    const crossed = cohort.filter((entry) => entry.callback.clearsFence && !entry.delayed.clearsFence).length;
    const card = el("div", "delay-card");
    card.append(el("h3", "", networks[chain].label), el("p", "delta", `${crossed} of ${cohort.length}`), el("p", "secondary", "Moved outside the 1% fence by seven seconds"));
    return card;
  }));
  const coverage = `${replay.records.length} of ${replay.attempted} paired quotes available. `;
  $("delay-method").textContent = coverage + replay.method + " " + replay.limitation;
}

function renderSelectedReplay() {
  $("delay-trade").textContent = `Trade #${selected.seq} · ${titleCase(selected.side)} ${selected.asset}`;
  if (!replay) {
    $("delay-results").textContent = "Historical quote data is unavailable.";
    return;
  }
  $("delay-results").replaceChildren(...chains.map((chain) => {
    const row = replay.records.find((entry) => entry.seq === Number(selected.seq) && entry.chain === chain);
    const card = el("div", "delay-card");
    card.append(el("h3", "", networks[chain].label));
    if (!row) {
      card.append(el("p", "secondary", copied(selected, chain) ? "No paired historical quote available." : "The vault did not fill, so no order size was recorded for replay."));
      return card;
    }
    const [, , inSymbol, outSymbol] = pair(selected, deployments[chain]);
    card.append(el("p", "secondary", `Fixed input ${formatAmount(row.amountIn, inSymbol)}`));
    for (const [snapshot, description] of [[row.callback, "Callback"], [row.delayed, "Seven seconds"]]) {
      card.append(el("p", "", `${description} · ${formatAmount(snapshot.output, outSymbol)}`));
      card.append(el("p", "secondary", `${signed(snapshot.shortfallBps)} vs leader · ${snapshot.clearsFence ? "Inside fence" : "Outside fence"}`));
    }
    return card;
  }));
}

function select(trade) {
  selected = trade;
  ++paperRun;
  paperQuotes = null;
  const url = new URL(location.href);
  url.searchParams.set("trade", trade.seq);
  history.replaceState(null, "", url);
  renderSelected();
  renderTrades();
  renderSelectedReplay();
}

try {
  const [csv, deployment, historical] = await Promise.all([
    read("loops.csv", "text"),
    read("deployment.json", "json"),
    read("delay-replay.json", "json").catch(() => null),
  ]);
  trades = parseLoops(csv);
  deployments = { base: deployment.base, uni: deployment.unichain };
  replay = historical;
  successful = Object.fromEntries(chains.map((chain) => [chain, trades.filter((trade) => copied(trade, chain))]));
  const initial = new URL(location.href).searchParams.get("trade") ?? "14";
  select(trades.find((trade) => trade.seq === initial) ?? trades.at(-1));
  renderMetrics();
  renderFence();
  renderReplaySummary();
  $("workspace").hidden = false;
  $("load-status").hidden = true;

  $("search").addEventListener("input", () => {
    visible = 18;
    renderTrades();
  });
  $("more").addEventListener("click", () => {
    visible += 18;
    renderTrades();
  });
  document.querySelectorAll("[data-filter]").forEach((button) => button.addEventListener("click", () => {
    filter = button.dataset.filter;
    visible = 18;
    document.querySelectorAll("[data-filter]").forEach((item) =>
      item.setAttribute("aria-pressed", String(item === button)));
    renderTrades();
  }));
  document.querySelectorAll("[data-example]").forEach((button) => button.addEventListener("click", () => {
    select(trades.find((trade) => trade.seq === button.dataset.example));
  }));
  $("fence").addEventListener("input", renderFence);
  $("paper-form").addEventListener("submit", paperFollow);
  $("paper-amount").addEventListener("input", () => {
    ++paperRun;
    paperQuotes = null;
    $("paper-results").textContent = "";
    $("quote-button").disabled = false;
  });
} catch {
  $("load-status").textContent = "The receipt data could not load. Refresh the page to retry.";
  $("quote-button").disabled = true;
}
