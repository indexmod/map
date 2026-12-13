import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { extractPastedArticleLinks, requestedArticleURL } from '../src/article.js';

const worker = await readFile(new URL('../worker/index.js', import.meta.url), 'utf8');
const html = process.env.MAP_CLIENT_HTML_PATH ? await readFile(process.env.MAP_CLIENT_HTML_PATH, 'utf8') : worker;
const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'))
  .replace('${MAX_CARDS}', '10')
  .replace('${extractPastedArticleLinks.toString()}', extractPastedArticleLinks.toString())
  .replace('${requestedArticleURL.toString()}', requestedArticleURL.toString());

function client(width, AudioContext) {
  class Element {
    style = { setProperty(key, value) { this[key] = value; } };
    children = [];
    textContent = '';
    className = '';
    events = {};
    href = '';
    dataset = {};
    attributes = {};
    offsetWidth = 120;
    offsetHeight = 44;
    classList = {
      add: (...names) => { this.className = [...new Set([...this.className.split(' '), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(' ').filter(name => !names.includes(name)).join(' '); },
      toggle: (name, on) => on ? this.classList.add(name) : this.classList.remove(name)
    };
    appendChild(child) { this.children.push(child); child.parent = this; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, fn) { this.events[name] = fn; }
    focus() {}
    setPointerCapture() {}
    releasePointerCapture() {}
    hasPointerCapture() { return false; }
  }

  const ws = new Element();
  const status = new Element();
  const soundToggle = new Element();
  const frames = new Map();
  const timers = new Map();
  let nextFrame = 1;
  let nextTimer = 1;
  let now = 0;
  const context = vm.createContext({
    innerWidth: width,
    innerHeight: 844,
    Element,
    URL,
    URLSearchParams,
    location: { search: '' },
    crypto: { randomUUID: () => 'new' },
    performance: { now: () => now },
    document: {
      documentElement: new Element(),
      body: new Element(),
      getElementById: id => ({ workspace: ws, 'sound-toggle': soundToggle, 'analysis-status': status })[id],
      createElement: () => new Element(),
      addEventListener() {}
    },
    window: { AudioContext, addEventListener() {} },
    getComputedStyle: () => ({ getPropertyValue: key => ({ '--dot-size': width < 600 ? '48' : '40', '--hit-size': '64' })[key] }),
    requestAnimationFrame: fn => { const id = nextFrame++; frames.set(id, fn); return id; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: fn => { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
    fetch: async () => ({ ok: true, json: async () => ({ generation: 2, cards: [] }) })
  });

  vm.runInContext(script.slice(0, script.indexOf('load().then(')), context);
  return {
    context,
    ws,
    soundToggle,
    run: code => vm.runInContext(code, context),
    frame: time => {
      now = time;
      const current = [...frames.values()];
      frames.clear();
      current.forEach(fn => fn(time));
    },
    flushTimers: () => {
      const current = [...timers.values()];
      timers.clear();
      current.forEach(fn => fn());
    }
  };
}

test('flat circles move smoothly, scatter on impact and bounce from the viewport edge', () => {
  const c = client(1000);
  c.run(`
    nodes.push(createNode({id:'a', title:'A', link:'https://indexmod.press/a', status:'ready', nx:.45, ny:.5, vx:100, vy:0}));
    nodes.push(createNode({id:'b', title:'B', link:'https://indexmod.press/b', status:'ready', nx:.55, ny:.5, vx:-100, vy:0}));
    nodes.forEach(node => ws.appendChild(node.el));
  `);

  const initial = c.run('nodes.map(node => ({ x:node.body.x, y:node.body.y, color:node.el.children[0].style.color, label:node.el.children[0].dataset.label }))');
  assert.equal(initial[0].color, '#000');
  assert.equal(initial[0].label, 'A');
  for (let time = 0; time <= 1850; time += 16) c.frame(time);
  const final = c.run('nodes.map(node => ({ x:node.body.x, y:node.body.y, vx:node.body.vx, vy:node.body.vy, radius:node.body.radius, color:node.el.children[0].style.color, labelVisible:node.el.className.includes("collision-visible") }))');

  assert.ok(final[0].x !== initial[0].x, 'circles should move between frames');
  assert.ok(final[0].vx < 0, 'first circle should bounce away after collision');
  assert.ok(final[1].vx > 0, 'second circle should bounce away after collision');
  assert.notEqual(final[0].color, '#000', 'collision should flash a visible color');
  assert.equal(final[0].labelVisible, true, 'first collision link should be visible');
  assert.equal(final[1].labelVisible, true, 'second collision link should be visible');
  assert.ok(Math.hypot(final[0].x - final[1].x, final[0].y - final[1].y) >= final[0].radius + final[1].radius - .2);
  c.flushTimers();
  assert.doesNotMatch(c.run('nodes[0].el.className'), /collision-visible/);
  assert.doesNotMatch(c.run('nodes[1].el.className'), /collision-visible/);

  c.run(`globalThis.edge = createNode({id:'edge', title:'Edge', link:'https://indexmod.press/edge', status:'ready', nx:.5, ny:.2, vx:400, vy:0});
    nodes.push(globalThis.edge); ws.appendChild(globalThis.edge.el);`);
  for (let time = 1856; time <= 5590; time += 16) c.frame(time);
  assert.ok(c.run('globalThis.edge.body.x') <= 980.1);
  assert.ok(c.run('globalThis.edge.body.vx') < 0, 'circle should reverse velocity at the right edge');
  const dot = c.run('globalThis.edge.el.children[0]');
  assert.notEqual(dot.style.color, '#000');
  assert.ok(Number(dot.style['--impact-scale']) > 1);
  assert.match(dot.className, /collision-flash/);
  assert.match(dot.className, /collision-visible/);
  assert.match(dot.className, /label-left/);
  assert.equal(dot.href, 'https://indexmod.press/edge#from-map');
  assert.equal(c.run('globalThis.edge.get().link'), 'https://indexmod.press/edge');
  const events = [];
  c.context.window.gtag = (...args) => events.push(args);
  dot.events.click({isTrusted:false, defaultPrevented:false});
  assert.equal(events.length, 0);
  dot.events.click({isTrusted:true, defaultPrevented:false});
  assert.equal(events.length, 1);
  assert.equal(events[0][1], 'map_article_opened');
  assert.equal(events[0][2].article_url, 'https://indexmod.press/edge');
  c.flushTimers();
  assert.equal(dot.style.color, '#000');
  assert.doesNotMatch(dot.className, /collision-visible|collision-flash/);
});

test('collision audio is opt-in and plays different notes with a swept filter', async () => {
  const oscillatorRamps = [];
  const filterRamps = [];
  const volumes = [];
  const nodes = [];
  const audioParam = ramps => ({
    setValueAtTime() {},
    setTargetAtTime: value => ramps.push(value),
    exponentialRampToValueAtTime: value => ramps.push(value)
  });
  const audioNode = { connect() {}, disconnect() {} };
  class AudioContext {
    state = 'suspended';
    currentTime = 0;
    destination = {};
    async resume() { this.state = 'running'; }
    createGain() { return { ...audioNode, gain: audioParam(volumes) }; }
    createBiquadFilter() { return { ...audioNode, frequency: audioParam(filterRamps), Q: {} }; }
    createOscillator() {
      const node = { ...audioNode, frequency: audioParam(oscillatorRamps), start() {}, stop() {} };
      nodes.push(node);
      return node;
    }
  }
  const c = client(1000, AudioContext);
  c.run(`
    const created = new Date().toISOString();
    nodes.push(createNode({id:'a', link:'https://indexmod.press/a', created, nx:.5, ny:.5, vx:100, vy:0}));
    nodes.push(createNode({id:'b', link:'https://indexmod.press/b', created, nx:.7, ny:.5, vx:-100, vy:0}));
    globalThis.hitEdge = (x,y,vx,vy) => {
      Object.assign(nodes[0].body,{x,y,vx,vy});
      nodes[0].step(0.02);
    };
  `);

  c.run('hitEdge(17,17,-100,-90)');
  assert.equal(nodes.length, 0);
  await c.soundToggle.events.click();
  assert.equal(c.soundToggle.attributes['aria-pressed'], 'true');

  c.run('hitEdge(17,17,-100,-90)');
  assert.equal(nodes.length, 1, 'a corner plays a single note');
  assert.ok(c.run('nodes[0].body.vx > 0 && nodes[0].body.vy > 0'));
  c.run('hitEdge(983,400,100,0)');
  c.run(`
    Object.assign(nodes[0].body,{x:490,y:400,vx:100,vy:0});
    Object.assign(nodes[1].body,{x:510,y:400,vx:-100,vy:0});
    resolveCircleCollision(nodes[0],nodes[1]);
  `);
  assert.equal(nodes.length, 3);
  assert.ok(oscillatorRamps[0] < oscillatorRamps[2] && oscillatorRamps[2] < oscillatorRamps[4]);
  assert.ok(filterRamps[0] > filterRamps[1], 'the filter should sweep up and then fall');
  assert.equal(nodes[0].type, 'sawtooth');

  await c.soundToggle.events.click();
  assert.equal(c.soundToggle.attributes['aria-pressed'], 'false');
  assert.equal(volumes.at(-1), 0);
  c.run('hitEdge(17,400,-100,0)');
  assert.equal(nodes.length, 3);
});

test('circle size follows article age and speed follows update freshness', () => {
  const c = client(1000);
  c.run(`
    globalThis.oldArticle = createNode({id:'old', title:'Old', link:'https://indexmod.press/old', status:'ready',
      analysis:{created:'2016-01-01', updated:'2026-09-01', result:{subjectYear:2026}}});
    globalThis.newArticle = createNode({id:'new', title:'New', link:'https://indexmod.press/new', status:'ready',
      analysis:{created:'2026-10-01', updated:'2026-09-01', result:{subjectYear:1950}}});
    globalThis.freshArticle = createNode({id:'fresh', title:'Fresh', link:'https://indexmod.press/fresh', status:'ready',
      analysis:{updated:new Date().toISOString().slice(0,10), result:{subjectYear:2026}}});
    globalThis.unupdatedArticle = createNode({id:'unupdated', title:'Unupdated', link:'https://indexmod.press/unupdated', status:'ready',
      analysis:{result:{subjectYear:2026}}});
  `);

  const metrics = c.run(`({
    oldSize:oldArticle.body.radius*2,
    newSize:newArticle.body.radius*2,
    freshSpeed:Math.hypot(freshArticle.body.vx,freshArticle.body.vy),
    unupdatedSpeed:Math.hypot(unupdatedArticle.body.vx,unupdatedArticle.body.vy)
  })`);
  assert.ok(metrics.oldSize > metrics.newSize, 'older articles should have larger circles');
  assert.ok(metrics.freshSpeed > metrics.unupdatedSpeed, 'recently updated articles should move faster');
  assert.ok(metrics.unupdatedSpeed < 22, 'articles without an update should stay near the low end of the speed range');
  const firstSize = c.run('motionSize({link:"https://indexmod.press/a"})');
  const secondSize = c.run('motionSize({link:"https://indexmod.press/b"})');
  assert.ok(firstSize >= 40 && firstSize <= 68 && secondSize >= 40 && secondSize <= 68);
  assert.notEqual(firstSize, secondSize, 'articles without dates can still differ in size');
  assert.equal(firstSize, c.run('motionSize({link:"https://indexmod.press/a"})'));
});

test('the served client has no logo, orbit or visible label layer', () => {
  assert.doesNotMatch(worker, /sphere-logo|orbit-layer|orbit-ring|class="label"|journey-trail/);
  assert.match(worker, /content:attr\(data-label\)/);
  assert.match(worker, /function resolveCircleCollision/);
  assert.match(worker, /const maxCards = \$\{MAX_CARDS\};/);
  assert.match(worker, /function motionSize/);
  assert.match(worker, /function motionSpeed/);
});

test('the nine newest circles are ranked on load and renumbered when a link is added', async () => {
  const c = client(1000);
  await c.run(`
    globalThis.fetch = async (path) => ({
      ok:true,
      json:async () => path === '/api/load' ? {
        generation:2,
        cards:Array.from({length:10},(_,i)=>({
          id:'old-'+i,title:'Article '+i,link:'https://indexmod.press/old-'+i,
          status:'ready',nx:.5,ny:.5
        }))
      } : path.startsWith('/api/title') ? {title:'New article'} : {status:'analyzed'}
    });
    load();
  `);
  const ranks = () => c.run("nodes.map(n=>n.el.children[0].children[0].textContent).join(',')");
  assert.equal(ranks(), ',9,8,7,6,5,4,3,2,1');
  await c.run("addArticle('https://indexmod.press/new-article',{nx:.5,ny:.5})");
  assert.equal(c.run('nodes.length'), 10);
  assert.equal(c.run('nodes[0].id'), 'old-1');
  assert.equal(ranks(), ',9,8,7,6,5,4,3,2,1');
  assert.equal(c.run('nodes[9].el.children[0].attributes["aria-label"]'), '1. New article');
  assert.equal(c.run('nodes[8].el.children[0].attributes["aria-label"]'), '2. Article 9');
  assert.equal(c.run('nodes[0].el.children[0].attributes["aria-label"]'), 'Article 1');
  await c.run("addArticle('https://indexmod.press/old-9',{nx:.5,ny:.5})");
  assert.equal(c.run('nodes[9].get().link'), 'https://indexmod.press/new-article');
  assert.equal(ranks(), ',9,8,7,6,5,4,3,2,1');
});

test('free movement covers less than half the distance at the same stored velocity', () => {
  const c = client(1000);
  c.run(`nodes.push(createNode({id:'slow',link:'https://indexmod.press/slow',nx:.25,ny:.5,vx:100,vy:0}));`);
  for (let time = 0; time <= 1000; time += 10) c.frame(time);
  assert.ok(Math.abs(c.run('nodes[0].body.x') - 295) < 0.01);
  assert.equal(c.run('nodes[0].body.vx'), 100, 'preserve the underlying physics velocity');
});

test('large dots lift and drift slowly; small dots rebound and settle without repeated sounds', () => {
  const c = client(1000);
  c.run(`
    globalThis.large = createNode({id:'large',link:'https://indexmod.press/large',created:'2000-01-01',updated:'2026-12-01',nx:.25,ny:.70});
    globalThis.small = createNode({id:'small',link:'https://indexmod.press/small',created:new Date().toISOString(),updated:'2026-12-01',nx:.75,ny:.70});
    nodes.push(large,small);
  `);
  assert.ok(c.run('Math.hypot(large.body.vx,large.body.vy) < Math.hypot(small.body.vx,small.body.vy)*.55'));
  assert.ok(c.run('small.inverseMass()<large.inverseMass() && small.elasticity()>large.elasticity()'));
  c.run(`
    Object.assign(large.body,{vx:0,vy:0});
    Object.assign(small.body,{vx:0,vy:0});
    globalThis.floor = innerHeight-small.body.radius-2;
    globalThis.hits = 0;
    const originalImpact = playImpactNote;
    playImpactNote = (note,force)=>{ hits++; originalImpact(note,force); };
  `);
  const heights = [];
  let previousVelocity = 0;
  let previousY = c.run('small.body.y');
  for(let time=0;time<=55000;time+=16){
    c.frame(time);
    const y = c.run('small.body.y');
    const vy = c.run('small.body.vy');
    if(previousVelocity<0 && vy>=0) heights.push(c.run('floor')-previousY);
    previousVelocity = vy;
    previousY = y;
  }
  assert.ok(heights.length >= 2 && heights[0]>50 && heights[1]<heights[0]);
  assert.ok(c.run('large.body.y < innerHeight*.7 && large.body.y > innerHeight*.2'));
  const resting = c.run('({ y:small.body.y, floor, vy:small.body.vy })');
  assert.ok(resting.y===resting.floor && resting.vy===0, JSON.stringify({resting,heights}));
  const hits = c.run('hits');
  assert.ok(hits>=2);
  for(let time=55008;time<=60000;time+=16) c.frame(time);
  assert.equal(c.run('hits'),hits,'a settled ball does not trigger a repeating floor note');
});

test('gravity does not move a held dot and release keeps the link and motion', () => {
  const c = client(390);
  c.run(`
    globalThis.held = createNode({id:'held',link:'https://indexmod.press/held',nx:.4,ny:.4});
    nodes.push(held);
    globalThis.hit = held.el.children[0];
    hit.events.pointerdown({button:0,clientX:held.body.x,clientY:held.body.y,pointerId:1,preventDefault(){}});
  `);
  c.frame(0);
  const position = c.run('held.body.y');
  for(let time=16;time<=2500;time+=16) c.frame(time);
  assert.equal(c.run('held.body.y'),position);
  assert.equal(c.run('held.inverseMass()'),0);
  c.run('hit.events.pointerup({pointerId:1})');
  for(let time=2512;time<=3500;time+=16) c.frame(time);
  assert.notEqual(c.run('held.body.y'),position);
  assert.equal(c.run('hit.href'),'https://indexmod.press/held#from-map');
});
