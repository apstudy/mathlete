// src/mapeditor/bakeWorker.mjs
var SKY_FACES = ["px", "nx", "py", "ny", "pz", "nz"];
onmessage = async (e) => {
  const { glue: glueUrl, wasm, skyBase, sky, positions, normals, diffuse, indices, sun } = e.data;
  try {
    const glue = await import(glueUrl);
    await glue.default({ module_or_path: wasm });
    const gl = new OffscreenCanvas(1, 1).getContext("webgl2", { antialias: false });
    if (!gl) throw new Error("this browser has no WebGL2 in workers");
    const baker = new glue.Baker(gl, positions, normals, diffuse, indices, sun);
    try {
      const faces = await Promise.all(SKY_FACES.map(async (f) => {
        const r = await fetch(`${skyBase}${sky}/skybox_${f}.jpg`);
        if (!r.ok) throw new Error(`${sky} ${f}: ${r.status}`);
        return createImageBitmap(await r.blob());
      }));
      baker.set_sky(...faces);
    } catch (err) {
      console.warn("Render: no skybox", err);
    }
    let shown = 0;
    for (; ; ) {
      const done = baker.step(20);
      const now = performance.now();
      if (done || now - shown > 100) {
        shown = now;
        postMessage(["progress", baker.pass_name(), baker.progress()]);
        const colors = baker.new_colors();
        if (colors) postMessage(["colors", colors], [colors.buffer]);
      }
      if (done) break;
      await new Promise((r) => setTimeout(r, 0));
    }
    const layers = baker.layers();
    postMessage(["done", layers], [layers.buffer]);
  } catch (err) {
    postMessage(["error", String(err && err.message || err)]);
  }
};
