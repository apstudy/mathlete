// src/mapeditor/mapEditor.mjs
var $ = (id) => document.getElementById(id);
var SKY_FACES = ["px", "nx", "py", "ny", "pz", "nz"];
var MODE_NAMES = ["Free For All", "Teams", "Captula the Spatula", "King of the Coop"];
var v = window.editorVersion || Date.now();
var ed = null;
var canvas = null;
var objects = {};
var palette = [];
var shownPalette = [];
var sliderKeys = "";
var skyLoading = null;
var bakeWorker = null;
async function bytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
async function bitmap(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return createImageBitmap(await r.blob());
}
function storage(fn) {
  try {
    return fn(localStorage);
  } catch (e) {
    return null;
  }
}
function sync() {
  const st = ed.take_storage();
  if (st) {
    for (const [k, val] of JSON.parse(st)) {
      storage((s) => val === null ? s.removeItem(k) : s.setItem(k, val));
    }
  }
  for (let a = ed.take_alert(); a !== void 0; a = ed.take_alert()) alert(a);
  const n = ed.take_notification();
  if (n) {
    try {
      new Notification("Shell Shockers Map Editor", { body: n });
    } catch (e) {
    }
  }
  if (ed.changed()) show(JSON.parse(ed.ui()));
  loadSky();
}
function setValue(el, value) {
  if (el && el.value !== value) el.value = value;
}
function show(ui) {
  for (let i = 0; i < palette.length; i++) {
    const idx = ui.palette[i];
    if (shownPalette[i] !== idx) {
      shownPalette[i] = idx;
      const ctx = palette[i].getContext("2d");
      ctx.clearRect(0, 0, 128, 128);
      if (idx && objects[idx]) ctx.drawImage(objects[idx], 0, 0);
    }
    palette[i].style.borderColor = i === ui.selected ? "white" : "black";
  }
  for (const button of $("toolBar").children) {
    const on = button.id === ui.tool;
    button.style.background = on ? "lightgray" : "black";
    button.children[0].style.display = on ? "block" : "none";
  }
  const menu = $("objectMenu");
  const open = menu.style.display === "block";
  if (ui.menuOpen && !open) {
    menu.style.display = "block";
    if (document.exitPointerLock) document.exitPointerLock();
  } else if (!ui.menuOpen && open) {
    menu.style.display = "none";
    $("tooltip").style.display = "none";
  }
  const f = ui.form;
  setValue($("mapName"), f.name);
  setValue($("filename"), f.filename);
  f.modes.forEach((on, i) => {
    const c = $("supportedMode" + i);
    if (c) c.checked = on;
  });
  setValue($("availability"), f.availability);
  setValue($("numPlayers"), f.numPlayers);
  setValue($("skyboxes"), f.skybox);
  if ($("rotation").selectedIndex !== f.rotation) $("rotation").selectedIndex = f.rotation;
  $("surfaceArea").innerText = "Surface Area: " + ui.stats[0];
  $("redSpawns").innerText = "Red Spawns: " + ui.stats[1];
  $("blueSpawns").innerText = "Blue Spawns: " + ui.stats[2];
  setValue($("sunColor"), ui.colors[0]);
  setValue($("ambientColor"), ui.colors[1]);
  setValue($("fogColor"), ui.colors[2]);
  const gi = ui.gi;
  $("editorUi").style.display = gi.state === "off" ? "block" : "none";
  $("renderProgress").style.display = gi.state === "baking" ? "block" : "none";
  $("renderComplete").style.display = gi.state === "done" ? "block" : "none";
  $("renderComposting").style.display = gi.state === "done" ? "block" : "none";
  if (gi.state === "baking") {
    $("renderPass").innerText = "Rendering pass: " + gi.pass;
    $("renderBar").value = gi.progress;
    $("renderTime").innerText = gi.timeLeft;
  }
  if (gi.state === "done") {
    $("renderTotalTime").innerText = gi.total;
    showSliders(gi.sliders);
  }
}
function showSliders(sliders) {
  const panel = $("compostControls");
  const keys = sliders.map((s) => s.key).join();
  if (keys !== sliderKeys) {
    sliderKeys = keys;
    panel.innerHTML = "";
    for (const s of sliders) {
      const range = document.createElement("input");
      range.id = s.key + "Slider";
      range.type = "range";
      range.style.width = "14em";
      range.min = s.min;
      range.max = s.max;
      range.step = s.step;
      range.value = s.value;
      range.oninput = () => {
        ed.slider_input(s.key, range.value);
        sync();
      };
      range.onchange = () => {
        ed.slider_change(s.key, range.value);
        sync();
      };
      panel.appendChild(range);
      const value = document.createElement("label");
      value.id = s.key + "SliderValue";
      value.htmlFor = range.id;
      value.style = "position: absolute; left: 16em";
      panel.appendChild(value);
      const name = document.createElement("label");
      name.htmlFor = range.id;
      name.innerText = s.name;
      name.style = "position: absolute; left: 19em";
      panel.appendChild(name);
    }
  }
  for (const s of sliders) {
    const range = $(s.key + "Slider");
    if (range && document.activeElement !== range) setValue(range, s.value);
    const value = $(s.key + "SliderValue");
    if (value) value.innerText = s.label;
  }
}
async function loadSky() {
  const want = ed.sky_wanted();
  if (want === ed.sky_loaded() || skyLoading === want) return;
  skyLoading = want;
  try {
    const faces = await Promise.all(SKY_FACES.map((f) => bitmap(`img/skyboxes/${want}/skybox_${f}.jpg`)));
    if (ed.sky_wanted() === want) ed.set_sky(want, ...faces);
  } catch (e) {
    console.error("Skybox", want, e);
    ed.sky_failed(want);
  }
  skyLoading = null;
}
function iconCanvas(id) {
  const c = document.createElement("canvas");
  c.id = id;
  c.width = 128;
  c.height = 128;
  c.style.width = "5.5em";
  c.style.height = "5.5em";
  c.style.background = "black";
  c.style.marginLeft = "2px";
  c.style.marginRight = "2px";
  c.style.cursor = "pointer";
  c.style.border = "solid";
  c.style.borderColor = "black";
  c.style.borderWidth = "0.3em";
  return c;
}
function buildObjectMenu() {
  const menu = $("objects");
  const tooltip = $("tooltip");
  const count = ed.piece_count();
  for (let idx = 1; idx <= count; idx++) {
    const c = iconCanvas("object" + idx);
    const px = ed.icon(idx);
    c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(px), 128, 128), 0, 0);
    c.pieceName = ed.piece_name(idx);
    c.addEventListener("click", (e) => {
      ed.object_clicked(idx, e.shiftKey);
      sync();
    });
    c.addEventListener("dblclick", (e) => {
      ed.object_clicked(idx, e.shiftKey);
      ed.toggle_object_menu();
      sync();
    });
    objects[idx] = c;
  }
  for (const idx of ed.menu_order()) menu.appendChild(objects[idx]);
  menu.onmouseleave = () => {
    tooltip.style.display = "none";
  };
  menu.onmousemove = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el && el.pieceName) {
      tooltip.style.display = "block";
      tooltip.innerText = el.pieceName;
      tooltip.style.transform = `translate(${e.clientX - tooltip.clientWidth / 2}px, ${e.clientY}px)`;
    } else {
      tooltip.style.display = "none";
    }
    return false;
  };
  const [themes, colliders] = JSON.parse(ed.filters());
  for (const [id, list] of [["themeFilter", themes], ["colliderFilter", colliders]]) {
    for (const t of list) {
      const o = document.createElement("option");
      o.text = t;
      $(id).add(o);
    }
  }
}
function buildPalette() {
  const el = $("palette");
  for (let i = 0; i < 10; i++) {
    const header = document.createElement("div");
    header.style.textShadow = "black 0 0 4px, black 0 0 4px";
    header.innerText = (i + 1) % 10;
    const c = iconCanvas("palette" + i);
    c.addEventListener("click", () => {
      ed.palette_clicked(i);
      sync();
    });
    c.addEventListener("dblclick", () => {
      ed.toggle_object_menu();
      sync();
    });
    header.appendChild(c);
    el.appendChild(header);
    palette.push(c);
  }
}
function buildSettings() {
  const modes = $("supportedModes");
  MODE_NAMES.forEach((name, i) => {
    const check = document.createElement("input");
    check.type = "checkbox";
    check.style.float = "left";
    check.style.marginRight = "0.5em";
    check.id = "supportedMode" + i;
    check.onchange = () => {
      ed.set_mode(i, check.checked);
      sync();
    };
    const label = document.createElement("label");
    label.innerText = name;
    label.appendChild(check);
    modes.appendChild(label);
    modes.appendChild(document.createElement("p"));
  });
  for (let i = 2; i <= 18; i++) {
    const op = document.createElement("option");
    op.label = i;
    op.value = i;
    $("numPlayers").appendChild(op);
  }
  for (const name of window.skyboxFolders || []) {
    const op = document.createElement("option");
    op.label = name;
    op.value = name;
    $("skyboxes").appendChild(op);
  }
  $("availability").onchange = (e) => {
    ed.set_availability(e.target.value);
    sync();
  };
  $("numPlayers").onchange = (e) => {
    ed.set_num_players(e.target.value);
    sync();
  };
  $("mapName").oninput = (e) => {
    ed.set_name(e.target.value);
    sync();
  };
  $("filename").oninput = (e) => {
    ed.set_filename(e.target.value);
    sync();
  };
  $("rotation").onchange = (e) => {
    ed.set_rotation_mode(e.target.selectedIndex);
    sync();
  };
}
function download(name, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
}
function openDialog(id) {
  $("dialog").style.display = "block";
  $(id).style.display = "block";
}
function closeDialog(id) {
  $("dialog").style.display = "none";
  $(id).style.display = "none";
}
function showGenerate() {
  const f = JSON.parse(ed.generate_fields());
  $("generateWidth").value = f.w;
  $("generateHeight").value = f.h;
  $("generateDepth").value = f.d;
  $("generateSeed").value = f.seed;
  openDialog("generateMap");
}
var call = (fn) => (...args) => {
  const r = fn(...args);
  sync();
  return r;
};
window.extern = {
  selectTool: call((id) => ed.select_tool(id)),
  toggleObjectMenu: call(() => ed.toggle_object_menu()),
  filterObjects() {
    const theme = $("themeFilter").value;
    const collider = $("colliderFilter").value;
    for (const [idx, c] of Object.entries(objects)) {
      c.style.display = ed.shown(Number(idx), theme, collider) ? "inline-block" : "none";
    }
  },
  onNewPressed: () => openDialog("confirmNew"),
  newMap: call(() => {
    closeDialog("confirmNew");
    ed.new_map();
  }),
  openMap() {
    const e = $("openHelper");
    e.value = "";
    e.click();
  },
  mapOpened(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (f) => {
      ed.open_loaded(f.target.result);
      sync();
    };
    ed.open_begin(file.name);
    sync();
    reader.readAsText(file);
  },
  renderMap: call(render),
  cleanup: call(() => ed.cleanup()),
  createBoundaries: call(() => ed.bounds()),
  saveMap() {
    const r = ed.save();
    sync();
    if (!r) return;
    const [name, text, preview, lightmap] = JSON.parse(r);
    download(name + ".json", new Blob([text], { type: "application/json" }));
    if (lightmap) {
      const lm = ed.lightmap();
      if (lm) download(name + ".lightmap", new Blob([lm], { type: "application/octect-stream" }));
    }
    if (preview) {
      const [w, h] = [1700, 880];
      const src = document.createElement("canvas");
      src.width = w;
      src.height = h;
      src.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(ed.preview()), w, h), 0, 0);
      const dest = document.createElement("canvas");
      dest.width = w / 4;
      dest.height = h / 4;
      dest.getContext("2d").drawImage(src, 0, 0, w / 4, h / 4);
      dest.toBlob((blob) => download(name + ".png", blob));
    }
  },
  testMap() {
    const url = ed.test_map();
    sync();
    window.open(url, "_blank");
  },
  openDialog,
  closeDialog,
  onGeneratePressed() {
    if (ed.edited()) openDialog("confirmGenerate");
    else showGenerate();
  },
  showGenerate,
  randomMap: call(() => ed.generate($("generateWidth").value, $("generateHeight").value, $("generateDepth").value, $("generateSeed").value)),
  setSunColor: call((value) => ed.set_sun_color(value)),
  setAmbientColor: call((value) => ed.set_ambient_color(value)),
  setFogColor: call((value) => ed.set_fog_color(value)),
  setupSkybox: call((value) => ed.set_skybox(value)),
  compostDefaults: call(() => ed.compost_defaults()),
  gi: { stop: call(() => {
    stopBake();
    ed.gi_stop();
  }) }
};
var here = (p) => new URL(p, location.href).href;
function render() {
  if (!ed.render_map()) return;
  const positions = ed.bake_positions();
  const normals = ed.bake_normals();
  const diffuse = ed.bake_diffuse();
  const indices = ed.bake_indices();
  stopBake();
  bakeWorker = new Worker(here(`js/mapEditBake.js?${v}`), { type: "module" });
  bakeWorker.onmessage = (e) => {
    const [kind, a, b] = e.data;
    if (kind === "progress") ed.bake_progress(a, b, Date.now());
    else if (kind === "colors") ed.bake_colors(a);
    else if (kind === "done") {
      ed.bake_done(a, Date.now());
      stopBake();
    } else if (kind === "error") {
      stopBake();
      ed.bake_failed(a);
    }
    sync();
  };
  bakeWorker.onerror = (e) => {
    stopBake();
    ed.bake_failed(e.message || "the worker stopped");
    sync();
  };
  bakeWorker.postMessage({
    glue: here(`rust/editor/editor.js?${v}`),
    wasm: here(`rust/editor/editor_bg.wasm?${v}`),
    skyBase: here("img/skyboxes/"),
    sky: ed.sky_wanted(),
    positions,
    normals,
    diffuse,
    indices,
    sun: ed.bake_sun()
  }, [positions.buffer, normals.buffer, diffuse.buffer, indices.buffer]);
}
function stopBake() {
  if (bakeWorker) bakeWorker.terminate();
  bakeWorker = null;
}
function locked() {
  return document.pointerLockElement === canvas;
}
function requestLock() {
  const p = canvas.requestPointerLock({ unadjustedMovement: true });
  if (p && p.catch) {
    p.catch((e) => {
      if (e.name === "NotSupportedError") canvas.requestPointerLock();
    });
  }
}
function listen() {
  canvas.tabIndex = 1;
  canvas.addEventListener("keydown", (e) => {
    if (ed.key_down(e.code, e.shiftKey, e.ctrlKey, e.altKey, e.metaKey)) e.preventDefault();
    sync();
  });
  canvas.addEventListener("keyup", (e) => {
    if (ed.key_up(e.code, e.shiftKey, e.ctrlKey, e.altKey, e.metaKey)) e.preventDefault();
    sync();
  });
  window.addEventListener("blur", () => ed.blur());
  canvas.addEventListener("pointerdown", (e) => {
    if (ed.pointer_down(e.button, e.buttons, e.shiftKey, locked(), performance.now())) requestLock();
    sync();
  });
  canvas.addEventListener("pointerup", (e) => {
    ed.pointer_up(e.button, e.buttons, locked());
    sync();
  });
  canvas.addEventListener("pointermove", (e) => {
    ed.pointer_move(e.movementX, e.movementY, e.buttons, locked());
    sync();
  });
  canvas.addEventListener("wheel", (e) => {
    ed.wheel(e.wheelDeltaY !== void 0 ? e.wheelDeltaY : -e.deltaY);
    sync();
  });
  document.addEventListener("pointerlockchange", () => {
    ed.pointer_lock_change(locked());
    sync();
  });
  window.addEventListener("contextmenu", (e) => e.preventDefault(), false);
  window.addEventListener("pagehide", () => {
    ed.unload();
    sync();
  });
}
function frame(now) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ed.frame(now, w, h);
  sync();
  requestAnimationFrame(frame);
}
async function main() {
  try {
    Notification.requestPermission();
  } catch (e) {
  }
  canvas = $("gameCanvas");
  const gl = canvas.getContext("webgl2", { antialias: true });
  const glue = await import(new URL(`rust/editor/editor.js?${v}`, location.href).href);
  await glue.default({ module_or_path: new URL(`rust/editor/editor_bg.wasm?${v}`, location.href) });
  const [mapGlb, itemsGlb, ground] = await Promise.all([
    bytes(`models/map.glb?${v}`),
    bytes(`rust/assets/models/items.glb?${v}`),
    bitmap("img/mapEditor/mapEdit.webp")
  ]);
  ed = new glue.MapEditor(gl, mapGlb, itemsGlb, JSON.stringify(window.skyboxFolders || []), Math.random());
  ed.set_ground(ground);
  buildObjectMenu();
  buildPalette();
  buildSettings();
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  ed.start(storage((s) => s.getItem("mapBackup")), storage((s) => s.getItem("mapBackupFilename")));
  sync();
  listen();
  requestAnimationFrame(frame);
  window.mapEditor = ed;
  if (!storage((s) => s.getItem("helpSeen"))) {
    openDialog("help");
    storage((s) => s.setItem("helpSeen", true));
  }
}
main().catch((e) => {
  console.error(e);
  alert("The map editor could not start: " + e.message);
});
