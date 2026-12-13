import prompt from '../prompts/map-semantic.md';
import { analyze, hash } from '../src/analyze.js';
import { canonicalURL, fetchArticle, extractPastedArticleLinks, requestedArticleURL } from '../src/article.js';
import { huggingFace } from '../src/huggingface.js';
import { cloudflareAI } from '../src/cloudflare.js';
const MAP_GENERATION = 2;
const MAX_CARDS = 10;
const GA_MEASUREMENT_ID = 'G-RERFC3F88M';
const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#fff"/><circle cx="14" cy="18" r="7" fill="#000"/><circle cx="42" cy="11" r="5" fill="#000"/><circle cx="53" cy="28" r="8" fill="#000"/><circle cx="22" cy="43" r="6" fill="#000"/><circle cx="46" cy="47" r="7" fill="#000"/><circle cx="32" cy="59" r="4" fill="#000"/></svg>`;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    if (url.pathname === "/favicon.svg") {
      return new Response(favicon, {
        headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=86400" }
      });
    }

    // =====================
    // UI
    // =====================
    if (url.pathname === "/") {
      return new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8"
        }
      });
    }

    // =====================
    // GET TITLE (STABLE FRONTMATTER)
    // =====================
    if (url.pathname === "/api/title") {
      const page = url.searchParams.get("url");

      try {
        const u = new URL(page);

        if (!u.hostname.includes("indexmod.press")) {
          return Response.json({ title: "Untitled" });
        }

        const slug = u.pathname.split("/").filter(Boolean).pop();
        if (!slug) {
          return Response.json({ title: "Untitled" });
        }

        const api = `${u.origin}/_get/${slug}`;
        const res = await fetch(api);

        if (!res.ok) {
          return Response.json({ title: "Untitled" });
        }

        const data = await res.json();
        const content = data?.content || "";

        const block = content.match(/---([\s\S]*?)---/);
        let title = null;

        if (block) {
          const t = block[1].match(/title:\s*([^\r\n]+)/i);
          if (t) title = t[1].trim();
        }

        return Response.json({
          title: title || data?.title || slug || "Untitled"
        });

      } catch {
        return Response.json({ title: "Untitled" });
      }
    }

    // =====================
    // LOAD
    // =====================
    if (url.pathname === "/api/reading-picks") {
      if (req.method !== "GET") return new Response("Use GET", {status:405,headers:{Allow:"GET"}});
      const state = await env.MAP_DB.get("map_state","json");
      const links = new Set();
      if (state?.generation === MAP_GENERATION && Array.isArray(state.cards)) {
        for (const card of state.cards.slice(-MAX_CARDS).reverse()) {
          try {
            const link = canonicalURL(card?.link);
            if (/^\/(?:legal|free-subdomain|new|edit|admin|home|index)$|^\/_/i.test(new URL(link).pathname)) continue;
            links.add(link);
          } catch {}
        }
      }
      return Response.json([...links], {headers:{
        "Access-Control-Allow-Origin":"https://indexmod.press",
        "Cache-Control":"public,max-age=60",
        "X-Robots-Tag":"noindex"
      }});
    }

    if (url.pathname === "/api/load") {
      const raw = await env.MAP_DB.get("map_state");
      const state = raw ? JSON.parse(raw) : { cards: [] };
      if (state.generation !== MAP_GENERATION) {
        const fresh = { generation: MAP_GENERATION, cards: [] };
        await env.MAP_DB.put("map_state", JSON.stringify(fresh));
        return Response.json(fresh);
      }
      const existingCards = Array.isArray(state.cards) ? state.cards : [];
      const cards = existingCards.slice(-MAX_CARDS);
      if (!Array.isArray(state.cards) || cards.length !== existingCards.length) {
        state.cards = cards;
        await env.MAP_DB.put("map_state", JSON.stringify(state));
      }
      return Response.json(state);
    }

    // Analysis is cached separately from map_state and never moves a card by itself.
    if (url.pathname === "/api/analyze") {
      if (req.method !== 'POST') return new Response('Use POST', { status: 405 });
      try {
        const body = await req.json();
        const { url: articleURL, raw } = await fetchArticle(body.link);
        const hour = new Date().toISOString().slice(0, 13);
        const limitKey = `rate:${await hash(`${req.headers.get('CF-Connecting-IP') || 'unknown'}:${hour}`)}`;
        const used = Number(await env.MAP_DB.get(limitKey)) || 0;
        if (used >= 30) return Response.json({ error: 'Analysis limit reached; try again later' }, { status: 429 });
        await env.MAP_DB.put(limitKey, String(used + 1), { expirationTtl: 7200 });
        const engine = env.MAP_AI_PROVIDER === 'hf' ? huggingFace(env) : cloudflareAI(env);
        const result = await analyze({ raw, prompt, mode: 'hf', model: engine.model,
          endpoint: engine.endpoint, infer: engine.infer, cache: env.MAP_DB, requireSeptember: false });
        return Response.json({ url: articleURL, ...result }, { headers: { 'Cache-Control': 'no-store' } });
      } catch (error) {
        return Response.json({ error: error.message }, { status: 502 });
      }
    }

    // =====================
    // SAVE
    // =====================
    if (url.pathname === "/api/save") {
      const data = await req.json();
      if (data?.generation !== MAP_GENERATION || !Array.isArray(data.cards)) return new Response('Outdated map state', { status: 409 });
      data.cards = data.cards.slice(-MAX_CARDS);
      await env.MAP_DB.put("map_state", JSON.stringify(data));
      return Response.json({ ok: true });
    }

    return new Response("not found", { status: 404 });
  }
};

const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Map — Indexmod</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
${GA_MEASUREMENT_ID ? `<script async src="https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag("js",new Date());gtag("config","${GA_MEASUREMENT_ID}");</script>` : ''}

<style>
:root{
  color-scheme:light;
  --dot-size:40px;
  --hit-size:64px;
}

*{
  box-sizing:border-box;
}

html,body{
  margin:0;
  width:100%;
  height:100%;
  overflow:hidden;
  background:#fff;
  color:#000;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;
}

body{
  overscroll-behavior:none;
}

#workspace{
  position:fixed;
  inset:0;
  z-index:0;
  touch-action:none;
}

#sound-toggle{
  position:fixed;
  top:calc(env(safe-area-inset-top) + 10px);
  right:calc(env(safe-area-inset-right) + 10px);
  z-index:1;
  width:44px;
  height:44px;
  padding:0;
  border:0;
  border-radius:50%;
  background:radial-gradient(circle at 32% 25%, #f8f8f8 0%, #d2d2d2 24%, #999 60%, #686868 100%);
  box-shadow:inset -4px -6px 10px #0003, 0 3px 7px #0003;
  animation:orb-breathe 3s ease-in-out infinite;
  cursor:pointer;
}

#sound-toggle[aria-pressed="true"]{
  box-shadow:inset -4px -6px 10px #0004, 0 0 0 3px #aaa4, 0 3px 8px #0003;
}
#radio-link{position:fixed;top:calc(env(safe-area-inset-top) + 10px);right:calc(env(safe-area-inset-right) + 64px);z-index:1;width:44px;height:44px;display:grid;place-items:center}
#radio-link::before{content:"";width:18px;height:18px;border-radius:50%;background:#000}
#radio-link:focus-visible,#sound-toggle:focus-visible{outline:2px solid #000;outline-offset:3px}
@keyframes orb-breathe{50%{transform:scale(1.09)}}
@media (prefers-reduced-motion:reduce){#sound-toggle{animation:none}}

.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}

.node.pending .dot::before{opacity:.5}
.node.error .dot::before{outline:3px solid #ff3b30}

.node{
  position:absolute;
  left:0;
  top:0;
  width:0;
  height:0;
  user-select:none;
  -webkit-user-select:none;
}

.dot{
  position:absolute;
  left:0;
  top:0;
  width:max(var(--hit-size),var(--dot-size));
  height:max(var(--hit-size),var(--dot-size));
  border-radius:50%;
  cursor:grab;
  touch-action:none;
  transform:translate(-50%,-50%);
  color:inherit;
  text-decoration:none;
}

.dot::before{
  content:"";
  position:absolute;
  left:50%;
  top:50%;
  width:var(--dot-size);
  height:var(--dot-size);
  border-radius:50%;
  background:radial-gradient(circle at 30% 24%, #ffffff70 0%, #ffffff22 22%, transparent 52%), currentColor;
  box-shadow:inset -3px -5px 8px #0007, 0 2px 4px #0003;
  transform:translate(-50%,-50%);
  pointer-events:none;
  transition:width 700ms ease,height 700ms ease,transform 460ms ease-out,background-color 300ms ease;
}

.dot-rank{
  position:absolute;
  inset:0;
  display:grid;
  place-items:center;
  color:#fff;
  font-size:clamp(12px,calc(var(--dot-size) * .32),24px);
  font-weight:700;
  line-height:1;
  text-shadow:0 0 2px #000,0 1px 2px #000;
  pointer-events:none;
}

.dot.collision-flash::before{
  transform:translate(-50%,-50%) scale(var(--impact-scale));
  transition-duration:700ms,700ms,90ms,90ms;
}

@media (prefers-reduced-motion:reduce){
  .dot.collision-flash::before{transform:translate(-50%,-50%)}
}

.node.collision-visible{
  z-index:1;
}

.node.dragging{
  z-index:10;
}

.node.hovering{
  z-index:20;
}

.node.dragging .dot{
  cursor:grabbing;
}

/* The article title is exposed through the link's aria-label and tooltip. */
.title,.label,.calculation-state{display:none}

.dot::after{
  content:attr(data-label);
  position:absolute;
  left:calc(50% + var(--dot-size)/2 + 10px);
  top:50%;
  display:block;
  opacity:0;
  visibility:hidden;
  width:max-content;
  max-width:min(420px,calc(50vw - var(--dot-size)/2 - 18px));
  padding:4px 7px;
  color:#000;
  background:#fff;
  font:14px/1.25 ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;
  text-decoration:underline;
  text-underline-offset:2px;
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
  transform:translateY(-50%);
  pointer-events:none;
  z-index:20;
  transition:opacity 320ms ease,visibility 0s linear 320ms;
}

.dot.label-left::after{
  left:auto;
  right:calc(50% + var(--dot-size)/2 + 10px);
}

.dot:hover::after,.dot:focus-visible::after,.dot.collision-visible::after{
  opacity:1;
  visibility:visible;
  pointer-events:auto;
  transition-delay:0s;
}
.dot:hover,.dot:focus-visible{z-index:20}

@media (max-width:600px), (pointer:coarse){
  :root{
    --dot-size:48px;
    --hit-size:64px;
  }
}
</style>
</head>

<body tabindex="0">
<div id="workspace"></div>
<button id="sound-toggle" type="button" aria-pressed="false" aria-label="Enable collision sound" hidden></button>
<a id="radio-link" href="https://onair.indexmod.press/" target="_blank" rel="noopener" aria-label="Open Indexmod on air"></a>
<output id="analysis-status" class="sr-only" aria-live="polite"></output>

<script>
const ws = document.getElementById("workspace");
let nodes = [];
let pasteQueue = Promise.resolve();
let savePromise = Promise.resolve();
let mapState = {};
let lastPointer = { x:innerWidth/2, y:innerHeight/2 };
const analysisStatus = document.getElementById("analysis-status");
const maxCards = ${MAX_CARDS};
${extractPastedArticleLinks.toString()}
${requestedArticleURL.toString()}

const motionBounds = {
  minSize:28,
  maxSize:96,
  unknownSizeMin:40,
  unknownSizeMax:68,
  minSpeed:18,
  maxSpeed:144,
  oldestYear:1900,
  ageWindowDays:3650,
  freshnessWindowDays:180
};

window.addEventListener("pointermove",e=>{ lastPointer = {x:e.clientX,y:e.clientY}; },{passive:true});

function updatePulse(){
  analysisStatus.textContent = "Map ready";
}

function trackMapEvent(name, data){
  if(typeof window.gtag !== "function") return;
  window.gtag("event",name,data);
}

function trackArticle(node, eventName = "map_article_published"){
  const data=node.get();
  trackMapEvent(eventName,{
    article_url:data.link,
    article_title:data.title,
    map_slot:nodes.indexOf(node)+1,
    active_points:nodes.length
  });
}

function trackLoadedArticles(){
  for(const node of nodes){
    const link=node.get().link;
    let alreadySeen=false;
    try { alreadySeen=sessionStorage.getItem("map-ga:"+link)==="1"; } catch {}
    if(alreadySeen) continue;
    try { sessionStorage.setItem("map-ga:"+link,"1"); } catch {}
    trackArticle(node,"map_article_active");
  }
}

async function analyzeNode(node){
  node.setStatus("pending");
  const response = await fetch("/api/analyze", {
    method:"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({link:node.get().link})
  });
  const analysis = await response.json();
  if (!response.ok) throw new Error(analysis.error || "Analysis failed");
  if (analysis.status === "analyzed") {
    if (!nodes.includes(node)) return analysis;
    node.setAnalysis(analysis);
    node.setStatus("ready");
    save().catch(error=>{analysisStatus.textContent=error.message;});
  }
  if (analysis.status !== "analyzed" && nodes.includes(node)) {
    throw new Error(analysis.reason || "Analysis failed");
  }
  return analysis;
}

function clamp(value,min,max){
  return Math.min(max,Math.max(min,value));
}

function normalizedPosition(d){
  if(Number.isFinite(d.nx) && Number.isFinite(d.ny)){
    return {
      x:clamp(d.nx,0.015,0.985),
      y:clamp(d.ny,0.025,0.975)
    };
  }

  // Миграция старых данных, которые были сохранены в пикселях.
  const oldX = Number.isFinite(d.x) ? d.x : innerWidth/2;
  const oldY = Number.isFinite(d.y) ? d.y : innerHeight/2;

  if(oldX >= 0 && oldX <= 1 && oldY >= 0 && oldY <= 1){
    return { x:oldX, y:oldY };
  }

  return {
    x:clamp(oldX/innerWidth,0.015,0.985),
    y:clamp(oldY/innerHeight,0.025,0.975)
  };
}

function articleSubjectYear(d,analysis){
  const value = analysis?.result?.subjectYear ?? d.subjectYear;
  return Number.isFinite(value) ? value : null;
}

function articleCreated(d,analysis){
  return analysis?.created || d.created || null;
}

function articleUpdated(d,analysis){
  return analysis?.updated || d.updated || null;
}

function parseArticleDate(value){
  if(typeof value !== "string" || !value.trim()) return null;
  const timestamp = Date.parse(value.length===10 ? value+"T12:00:00Z" : value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function articleAgeRatio(d,analysis,now=Date.now()){
  const created = parseArticleDate(articleCreated(d,analysis));
  if(created !== null){
    const ageDays = Math.max(0,(now-created)/86400000);
    return clamp(ageDays/motionBounds.ageWindowDays,0,1);
  }

  const year = articleSubjectYear(d,analysis);
  if(year === null) return null;
  const currentYear = new Date(now).getUTCFullYear();
  const range = Math.max(1,currentYear-motionBounds.oldestYear);
  return clamp((currentYear-year)/range,0,1);
}

function articleFreshnessRatio(updated,now=Date.now()){
  const timestamp = parseArticleDate(updated);
  if(timestamp === null) return 0;
  const ageDays = Math.max(0,(now-timestamp)/86400000);
  return clamp(1-ageDays/motionBounds.freshnessWindowDays,0,1);
}

function motionSize(d,analysis){
  const age = articleAgeRatio(d,analysis);
  if(age !== null) return motionBounds.minSize + age*(motionBounds.maxSize-motionBounds.minSize);

  // Keep the size stable for a link while article dates are unavailable.
  let linkHash = 0;
  for(const char of d.link || "") linkHash = (Math.imul(linkHash,31)+char.codePointAt(0))>>>0;
  const range = motionBounds.unknownSizeMax-motionBounds.unknownSizeMin+1;
  return motionBounds.unknownSizeMin + linkHash%range;
}

function sizeRatioForMotion(dotSize){
  return clamp((dotSize-motionBounds.minSize)/(motionBounds.maxSize-motionBounds.minSize),0,1);
}

function motionSpeed(d,analysis,dotSize=motionSize(d,analysis)){
  const freshness = articleFreshnessRatio(articleUpdated(d,analysis));
  const freshnessSpeed = motionBounds.minSpeed + freshness*(motionBounds.maxSpeed-motionBounds.minSpeed);
  return freshnessSpeed*(1.16-0.69*sizeRatioForMotion(dotSize));
}

function gravityProfile(dotSize){
  const size = sizeRatioForMotion(dotSize);
  const t = clamp((size-0.16)/0.58,0,1);
  const float = t*t*(3-2*t);
  // Stylized inverse sizing: small dots have more mass and more rebound.
  return {
    gravity:88-86*float,
    buoyancy:0.6*float,
    damping:0.12+0.9*float,
    restitution:0.83-0.29*float,
    inverseMass:1/(2.1-1.25*size),
    float
  };
}

const collisionColors = ["#ef4444","#2563eb","#f59e0b","#10b981","#8b5cf6","#ec4899"];
let collisionColorIndex = 0;

function nextCollisionColor(){
  const color = collisionColors[collisionColorIndex % collisionColors.length];
  collisionColorIndex++;
  return color;
}

const edgeNotes = {left:60,right:64,top:67,bottom:57};
const circleNotes = [69,67,64,62,60];
const soundToggle = document.getElementById("sound-toggle");
const AudioContextClass = window.AudioContext || window.webkitAudioContext;
let audioContext;
let soundOutput;
let soundEnabled = false;
let activeVoices = 0;

function setSoundEnabled(enabled){
  soundEnabled = enabled;
  soundToggle.setAttribute("aria-pressed",String(enabled));
  soundToggle.setAttribute("aria-label", enabled ? "Disable collision sound" : "Enable collision sound");
  if(soundOutput){
    soundOutput.gain.setTargetAtTime(enabled ? 0.32 : 0,audioContext.currentTime,0.015);
  }
}

if(AudioContextClass){
  soundToggle.hidden = false;
  soundToggle.addEventListener("click",async()=>{
    if(soundEnabled){
      setSoundEnabled(false);
      return;
    }
    try{
      if(!audioContext){
        audioContext = new AudioContextClass();
        soundOutput = audioContext.createGain();
        soundOutput.gain.value = 0;
        soundOutput.connect(audioContext.destination);
      }
      setSoundEnabled(true);
      await audioContext.resume();
    }catch{
      setSoundEnabled(false);
    }
  });
}

function playImpactNote(note,force){
  if(!soundEnabled || audioContext.state!=="running" || activeVoices>=4) return;
  const now = audioContext.currentTime;
  const frequency = 440*Math.pow(2,(note-69)/12);
  const strength = clamp(force/240,0,1);
  const duration = 0.38 + strength*0.12;
  const oscillator = audioContext.createOscillator();
  const filter = audioContext.createBiquadFilter();
  const level = audioContext.createGain();

  oscillator.type = "sawtooth";
  oscillator.frequency.setValueAtTime(frequency*0.94,now);
  oscillator.frequency.exponentialRampToValueAtTime(frequency,now+0.07);
  oscillator.frequency.exponentialRampToValueAtTime(frequency*0.96,now+duration);
  filter.type = "bandpass";
  filter.Q.value = 1.6;
  filter.frequency.setValueAtTime(frequency*1.7,now);
  filter.frequency.exponentialRampToValueAtTime(frequency*4.2,now+0.10);
  filter.frequency.exponentialRampToValueAtTime(frequency*1.15,now+duration);
  level.gain.setValueAtTime(0.0001,now);
  level.gain.exponentialRampToValueAtTime(0.09+strength*0.10,now+0.03);
  level.gain.exponentialRampToValueAtTime(0.0001,now+duration);

  oscillator.connect(filter);
  filter.connect(level);
  level.connect(soundOutput);
  activeVoices++;
  oscillator.onended = ()=>{
    oscillator.disconnect();
    filter.disconnect();
    level.disconnect();
    activeVoices--;
  };
  oscillator.start(now);
  oscillator.stop(now+duration);
}

// =====================
// PASTE
// =====================
function updateRecencyRanks(){
  // State is stored oldest first; rank only the nine newest entries.
  nodes.forEach((node,index)=>{
    const rank = nodes.length-index;
    node.setRank(rank<=9 ? rank : null);
  });
}

async function addArticle(articleURL,insertionPosition){
  if(nodes.some(node=>node.get().link===articleURL)) return;
  try{
    const node = createNode({
      id:crypto.randomUUID(),title:articleURL.split("/").pop(),link:articleURL,
      status:"pending",...insertionPosition
    });
    ws.appendChild(node.el);
    nodes.push(node);
    while(nodes.length>maxCards) nodes.shift().el.remove();
    updateRecencyRanks();
    updatePulse();
    const initialSave = save();
    const titleRequest = fetch("/api/title?url="+encodeURIComponent(articleURL))
      .then(response=>response.ok?response.json():null).catch(()=>null);
    analyzeNode(node).catch(error=>{
      node.setStatus("error");
      analysisStatus.textContent=error.message;
    });
    Promise.all([initialSave, titleRequest]).then(([,meta])=>{
      if(meta?.title && nodes.includes(node)){
        node.setTitle(meta.title);
        save().catch(error=>{analysisStatus.textContent=error.message;});
      }
      if(nodes.includes(node)) trackArticle(node);
    }).catch(()=>{});
    await initialSave;
  }catch(error){
    analysisStatus.textContent=error.message;
  }
}

document.body.focus({preventScroll:true});
document.body.addEventListener("pointerdown",e=>{
  if(e.target instanceof Element && !e.target.closest("a")) document.body.focus({preventScroll:true});
});
document.addEventListener("paste",e=>{
  const links = extractPastedArticleLinks(e.clipboardData?.getData("text")||"");
  if(!links.length) return;
  e.preventDefault();
  const insertionPosition = cursorPosition();
  for(const link of links){
    pasteQueue = pasteQueue.then(()=>addArticle(link,insertionPosition));
  }
});

// =====================
// NODE
// =====================
function createNode(d){
  const el = document.createElement("div");
  el.className = "node " + (d.status || (d.analysis ? "ready" : "pending"));

  const dot = document.createElement("a");
  dot.className = "dot";
  dot.style.color = "#000";
  const readingUrl = new URL(d.link);
  readingUrl.hash = "from-map";
  dot.href = readingUrl.href;
  dot.target = "_blank";
  dot.rel = "noopener noreferrer";
  dot.title = d.title || d.link;
  dot.dataset.label = d.title || d.link;
  const rankLabel = document.createElement("span");
  rankLabel.className = "dot-rank";
  rankLabel.setAttribute("aria-hidden","true");
  dot.appendChild(rankLabel);
  function updateLinkLabel(){
    const title = d.title || d.link;
    const rank = rankLabel.textContent;
    dot.setAttribute("aria-label",rank ? rank+". "+title : title);
  }
  updateLinkLabel();
  el.appendChild(dot);

  const position = normalizedPosition(d);
  let analysis = d.analysis || null;
  let status = d.status || (analysis ? "ready" : "pending");
  const hasInitialVelocity = Number.isFinite(d.vx) || Number.isFinite(d.vy);
  const body = {
    x:position.x*innerWidth,
    y:position.y*innerHeight,
    vx:Number.isFinite(d.vx) ? d.vx : 0,
    vy:Number.isFinite(d.vy) ? d.vy : 0,
    radius:0
  };
  if(!body.vx && !body.vy){
    const angle = Math.random()*Math.PI*2;
    const speed = 34+Math.random()*28;
    body.vx = Math.cos(angle)*speed;
    body.vy = Math.sin(angle)*speed;
  }

  let profile = null;
  let flightTime = position.x*8;
  const hoverAnchor = position.y;

  let drag = false;
  let dragMoved = false;
  let offsetX = 0;
  let offsetY = 0;
  let previousDrag = null;
  let suppressClick = false;
  let colorTimer = 0;
  let collisionLabelTimer = 0;

  function setVelocityMagnitude(speed){
    const currentSpeed = Math.hypot(body.vx,body.vy);
    const angle = currentSpeed > 0 ? Math.atan2(body.vy,body.vx) : Math.random()*Math.PI*2;
    body.vx = Math.cos(angle)*speed;
    body.vy = Math.sin(angle)*speed;
  }

  function applyMotionProfile(adjustVelocity){
    const dotSize = motionSize(d,analysis);
    body.radius = dotSize/2;
    dot.style.setProperty("--dot-size",dotSize+"px");
    profile = gravityProfile(dotSize);
    if(adjustVelocity) setVelocityMagnitude(motionSpeed(d,analysis,dotSize));
  }

  function keepInside(reportImpact){
    const minX = Math.min(body.radius+2,innerWidth/2);
    const maxX = innerWidth-minX;
    const minY = Math.min(body.radius+2,innerHeight/2);
    const maxY = innerHeight-minY;
    let horizontal = null;
    let vertical = null;

    if(body.x<=minX && body.vx<0) horizontal = "left";
    if(body.x>=maxX && body.vx>0) horizontal = "right";
    if(body.y<=minY && body.vy<0) vertical = "top";
    if(body.y>=maxY && body.vy>0) vertical = "bottom";
    body.x = clamp(body.x,minX,maxX);
    body.y = clamp(body.y,minY,maxY);
    const xForce = horizontal ? Math.abs(body.vx) : 0;
    const yForce = vertical ? Math.abs(body.vy) : 0;
    if(horizontal) body.vx *= -profile.restitution;
    if(vertical){
      if(vertical==="bottom" && yForce<12 && profile.float<0.7){
        // Resting contact, not a series of tiny impacts every frame.
        body.vy = 0;
        vertical = null;
      }else{
        body.vy *= -profile.restitution;
      }
    }

    if(reportImpact && (horizontal || vertical)){
      const verticalForce = vertical ? yForce : 0;
      const edge = horizontal && xForce>=verticalForce ? horizontal : vertical;
      const force = Math.max(xForce,verticalForce);
      showImpact(nextCollisionColor(),force);
      playImpactNote(edgeNotes[edge],force);
    }
  }

  function render(reportImpact=false){
    keepInside(reportImpact && !drag);
    position.x = clamp(body.x/innerWidth,0.015,0.985);
    position.y = clamp(body.y/innerHeight,0.025,0.975);
    el.style.left = body.x+"px";
    el.style.top = body.y+"px";
    dot.classList.toggle("label-left",body.x>innerWidth/2);
  }

  function showImpact(color,force){
    const scale = 1.15 + 0.16*clamp(force/240,0,1);
    dot.style.setProperty("--impact-scale",String(scale));
    dot.style.color = color;
    dot.classList.add("collision-flash");
    clearTimeout(colorTimer);
    colorTimer = setTimeout(()=>{
      dot.style.color = "#000";
      dot.classList.remove("collision-flash");
    },560);

    el.classList.add("collision-visible");
    dot.classList.add("collision-visible");
    clearTimeout(collisionLabelTimer);
    collisionLabelTimer = setTimeout(()=>{
      el.classList.remove("collision-visible");
      dot.classList.remove("collision-visible");
    },3600);
  }

  function moveTo(clientX,clientY,offsetX,offsetY){
    const now = performance.now();
    const previous = previousDrag || {x:body.x,y:body.y,time:now};
    body.x = clientX-offsetX;
    body.y = clientY-offsetY;
    keepInside(false);
    const seconds = Math.max((now-previous.time)/1000,0.001);
    body.vx = clamp((body.x-previous.x)/seconds,-220,220);
    body.vy = clamp((body.y-previous.y)/seconds,-220,220);
    dragMoved ||= Math.hypot(body.x-previous.x,body.y-previous.y)>4;
    previousDrag = {x:body.x,y:body.y,time:now};
    render();
  }

  function step(seconds){
    if(drag || seconds<=0) return;
    flightTime += seconds;
    const hoverY = innerHeight*(0.26+0.38*hoverAnchor+0.04*Math.sin(flightTime*0.72));
    const acceleration = profile.gravity+(hoverY-body.y)*profile.buoyancy;
    const floor = innerHeight-Math.min(body.radius+2,innerHeight/2);
    const grounded = body.y>=floor-0.02 && body.vy>=0 && body.vy<12 && acceleration>=0 && profile.float<0.7;
    if(grounded){
      body.y = floor;
      body.vy = 0;
      body.vx *= Math.exp(-1.9*seconds);
      if(Math.abs(body.vx)<1) body.vx = 0;
    }else{
      body.vy = (body.vy+acceleration*seconds)*Math.exp(-profile.damping*seconds);
    }
    body.x += body.vx*seconds;
    body.y += body.vy*seconds;
    keepInside(true);
  }

  function setStatus(value){
    status=value;
    el.classList.remove("pending","ready","error");
    el.classList.add(value);
  }

  dot.addEventListener("pointerdown",e=>{
    if(e.button!==0) return;
    e.preventDefault();
    drag = true;
    dragMoved = false;
    offsetX = e.clientX-body.x;
    offsetY = e.clientY-body.y;
    previousDrag = {x:body.x,y:body.y,time:performance.now()};
    el.classList.add("dragging");
    dot.setPointerCapture(e.pointerId);
  });

  dot.addEventListener("pointermove",e=>{
    if(!drag) return;
    moveTo(e.clientX,e.clientY,offsetX,offsetY);
  });

  dot.addEventListener("pointerenter",()=>el.classList.add("hovering"));
  dot.addEventListener("pointerleave",()=>el.classList.remove("hovering"));

  function finishDrag(e){
    if(!drag) return;
    drag = false;
    el.classList.remove("dragging");
    suppressClick = dragMoved;
    if(dot.hasPointerCapture(e.pointerId)){
      dot.releasePointerCapture(e.pointerId);
    }
    previousDrag = null;
    if(dragMoved) save();
  }

  dot.addEventListener("pointerup",finishDrag);
  dot.addEventListener("pointercancel",finishDrag);
  dot.addEventListener("click",e=>{
    if(suppressClick){
      e.preventDefault();
      suppressClick = false;
      return;
    }
    if (!e.isTrusted || e.defaultPrevented) return;
    trackMapEvent("map_article_opened",{
      article_url:d.link,
      article_title:d.title,
      map_slot:nodes.findIndex(node=>node.el===el)+1,
      active_points:nodes.length
    });
  });

  applyMotionProfile(!hasInitialVelocity);
  render();
  setStatus(status);

  return {
    id:d.id,
    el,
    position,
    body,
    inverseMass:()=>drag ? 0 : profile.inverseMass,
    elasticity:()=>profile.restitution,
    step,
    showImpact,
    setTitle:value=>{d.title=value;dot.title=value;dot.dataset.label=value;updateLinkLabel();},
    setRank:value=>{rankLabel.textContent=value===null ? "" : String(value);updateLinkLabel();},
    setAnalysis:value=>{ analysis = value; applyMotionProfile(true); render(); },
    setStatus,
    render,
    get:()=>({
      id:d.id,
      title:d.title,
      link:d.link,
      analysis,
      status,
      nx:Number(position.x.toFixed(6)),
      ny:Number(position.y.toFixed(6))
    })
  };
}

function cursorPosition(){
  const margin = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--hit-size"))/2+12;
  return {
    nx:clamp(lastPointer.x,margin,innerWidth-margin)/innerWidth,
    ny:clamp(lastPointer.y,margin,innerHeight-margin)/innerHeight
  };
}

function resolveCircleCollision(first,second){
  const a = first.body;
  const b = second.body;
  const dx = b.x-a.x;
  const dy = b.y-a.y;
  const distance = Math.hypot(dx,dy);
  const minimum = a.radius+b.radius;
  if(distance>=minimum) return;

  let nx = distance ? dx/distance : 0;
  let ny = distance ? dy/distance : 0;
  if(!distance){
    const angle = (first.id.length+second.id.length)%360*Math.PI/180;
    nx = Math.cos(angle);
    ny = Math.sin(angle);
  }

  const inverseA = first.inverseMass();
  const inverseB = second.inverseMass();
  const inverseTotal = inverseA+inverseB;
  if(!inverseTotal) return;
  const correction = (minimum-distance+0.1)/inverseTotal;
  a.x -= nx*correction*inverseA;
  a.y -= ny*correction*inverseA;
  b.x += nx*correction*inverseB;
  b.y += ny*correction*inverseB;

  const relativeVelocity = (b.vx-a.vx)*nx+(b.vy-a.vy)*ny;
  if(relativeVelocity<0){
    const elasticity = (first.elasticity()+second.elasticity())/2;
    const impulse = -(1+elasticity)*relativeVelocity/inverseTotal;
    a.vx -= impulse*nx*inverseA;
    a.vy -= impulse*ny*inverseA;
    b.vx += impulse*nx*inverseB;
    b.vy += impulse*ny*inverseB;
    const force = -relativeVelocity;
    if(force<8) return;
    const color = nextCollisionColor();
    first.showImpact(color,force);
    second.showImpact(color,force);
    const meanSize = a.radius+b.radius;
    const sizeRatio = clamp((meanSize-motionBounds.minSize)/(motionBounds.maxSize-motionBounds.minSize),0,1);
    playImpactNote(circleNotes[Math.round(sizeRatio*(circleNotes.length-1))],force);
  }
}

let lastFrame = performance.now();

function physicsFrame(now){
  const seconds = Math.min(Math.max((now-lastFrame)/1000,0),0.035)*0.45;
  lastFrame = now;
  for(const node of nodes) node.step(seconds);
  for(let first=0;first<nodes.length;first++){
    for(let second=first+1;second<nodes.length;second++){
      resolveCircleCollision(nodes[first],nodes[second]);
    }
  }
  for(const node of nodes) node.render(true);
  requestAnimationFrame(physicsFrame);
}

requestAnimationFrame(physicsFrame);

// =====================
// SAVE / LOAD
// =====================
async function save(){
  const body = JSON.stringify({ ...mapState, cards:nodes.map(n=>n.get()) });

  savePromise = savePromise
    .catch(()=>{})
    .then(async()=>{
      const response = await fetch("/api/save",{
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body
      });
      if (!response.ok) throw new Error("Map save failed: " + response.status);
    });

  return savePromise;
}

async function load(){
  const r = await fetch("/api/load");
  const d = await r.json();
  mapState = d;

  for(const i of (d.cards||[])){
    const n = createNode(i);
    ws.appendChild(n.el);
    nodes.push(n);
  }
  while (nodes.length > maxCards) nodes.shift().el.remove();
  updateRecencyRanks();
  if ((d.cards||[]).length > maxCards) await save();
}

window.addEventListener("resize",()=>{
  for(const node of nodes) node.render();
});

load().then(()=>{
  trackLoadedArticles();
  const articleURL = requestedArticleURL(location.search);
  if (articleURL) {
    pasteQueue = pasteQueue.then(()=>addArticle(articleURL,cursorPosition()));
  }
  for (const node of nodes.filter(n => !n.get().analysis)) {
    analyzeNode(node).catch(error => { node.setStatus("error"); analysisStatus.textContent = error.message; });
  }
}).catch(error => { analysisStatus.textContent = error.message; });
</script>

</body>
</html>`;
