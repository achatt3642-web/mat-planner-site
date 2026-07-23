/* MAT Planner web demo — drives the preloaded-study workspace.
   The 3D scene iframe is same-origin, so we script its Plotly instance directly.
   Axis contract (matches desktop app): X=ML, Y=AP, Z=SI. */

(function () {
  "use strict";

  var TRACE = {
    femur: "Femur bone",
    tibia: "Tibia bone",
    medGraft: "Medial allograft (v11)",
    latGraft: "Lateral allograft (v11)"
  };

  var S = null;            // study.json payload
  var sceneWin = null;     // scene iframe window
  var gd = null;           // plotly graph div inside iframe
  var Plotly = null;
  var idx = {};            // trace name -> index
  var base = {};           // graft name -> {x,y,z Float64Array, cx,cy,cz}
  var initialCamera = null;
  var markerIdx = null;    // [antIdx, postIdx] for fixation entry markers
  var sceneReady = false;
  var editorLoaded = false;

  var pose = { ap: 0, ml: 0, si: 0, rx: 0, ry: 0, rz: 0 };
  var lockedPose = { ap: 0, ml: 0, si: 0, rx: 0, ry: 0, rz: 0 };
  var offsets = { ant: { x: 0, y: 0 }, post: { x: 0, y: 0 } };
  var offsets0 = { ant: { x: 0, y: 0 }, post: { x: 0, y: 0 } };
  var activeComp = "medial";
  var technique = "Soft tissue";
  var rafPending = false;

  function $(id) { return document.getElementById(id); }
  function fmt(v, dp) { return Number(v).toFixed(dp === undefined ? 1 : dp); }

  /* ---------- study facts + metrics ---------- */

  function chip(html) {
    var s = document.createElement("span");
    s.className = "fact-chip";
    s.innerHTML = html;
    return s;
  }

  function fillStudy() {
    var f = $("study-facts");
    if (!f) return;
    f.textContent = "";
    var d = S.demographics || {};
    f.appendChild(chip("Side <b>" + String(S.side || "?").toUpperCase() + " knee</b>"));
    f.appendChild(chip("Source <b>DICOM series</b> · <span class=\"mono\">" + (S.mri_source_label || "series") + "</span>"));
    f.appendChild(chip("Session <b>" + (S.session_date || "—") + "</b>"));
    f.appendChild(chip("Patient <b>" + fmt(d.age, 0) + d.sex + "</b> · BMI <b>" + fmt(d.BMI, 1) + "</b> · " + fmt(d.height, 1) + " cm · " + fmt(d.weight, 1) + " kg"));
    f.appendChild(chip("Segmentation <b>nnU-Net v2</b> · <span class=\"mono\">" + (S.selected_segmentation_model || "registry") + "</span>"));
    f.appendChild(chip("Scaffold <b>" + (S.scaffold_predictor_version || "v11") + "</b> · " + (S.side_inference_method ? "side: " + S.side_inference_method : "two-stage")));
    $("study-run-id").textContent = S.run_id;
    $("study-status").textContent = S.status || "Ready for planning";
    var msv = $("mod-scaffold-version");
    if (msv) msv.textContent = S.scaffold_predictor_version || "v11";
  }

  function metricCard(label, value, sub) {
    return "<div class=\"metric-card\"><span class=\"m-label\">" + label + "</span>" +
      "<span class=\"m-value\">" + value + "</span>" +
      (sub ? "<span class=\"m-sub\">" + sub + "</span>" : "") + "</div>";
  }

  function fillMetrics() {
    var p = S.predictions_mm || {}, u = S.uncertainty_mm || {};
    var html = "";
    html += metricCard("Medial graft (v11)",
      fmt(p.medial_length_mm) + " × " + fmt(p.medial_width_mm) + " mm",
      "±" + fmt(u.medial_length_mm) + " / ±" + fmt(u.medial_width_mm) + " mm");
    html += metricCard("Lateral graft (v11)",
      fmt(p.lateral_length_mm) + " × " + fmt(p.lateral_width_mm) + " mm",
      "±" + fmt(u.lateral_length_mm) + " / ±" + fmt(u.lateral_width_mm) + " mm");
    if (S.tibia_span_before_mm) {
      html += metricCard("Tibial ML span",
        fmt(S.tibia_span_before_mm) + " → " + fmt(S.tibia_span_after_mm) + " mm",
        "shaft reconstruction check");
    }
    html += metricCard("Locked pose",
      "AP " + fmt(lockedPose.ap) + " · ML " + fmt(lockedPose.ml) + " · SI " + fmt(lockedPose.si) + " mm",
      "rot x/y/z " + fmt(lockedPose.rx) + "° / " + fmt(lockedPose.ry) + "° / " + fmt(lockedPose.rz) + "°");
    $("metrics-strip").innerHTML = html;
  }

  /* ---------- scene plumbing ---------- */

  function decodeAxis(v) {
    if (Array.isArray(v)) return Float64Array.from(v);
    if (ArrayBuffer.isView(v)) return Float64Array.from(v);
    if (v && typeof v === "object" && typeof v.bdata === "string") {
      var bin = atob(v.bdata);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var map = { f8: Float64Array, f4: Float32Array, i4: Int32Array, u4: Uint32Array, i2: Int16Array, u2: Uint16Array, i1: Int8Array, u1: Uint8Array };
      var DT = map[v.dtype] || Float64Array;
      return Float64Array.from(new DT(bytes.buffer));
    }
    return null;
  }

  function cacheGraft(name) {
    var t = gd.data[idx[name]];
    var x = decodeAxis(t.x), y = decodeAxis(t.y), z = decodeAxis(t.z);
    if (!x || !y || !z) return null;
    var cx = 0, cy = 0, cz = 0, n = x.length;
    for (var i = 0; i < n; i++) { cx += x[i]; cy += y[i]; cz += z[i]; }
    return { x: x, y: y, z: z, cx: cx / n, cy: cy / n, cz: cz / n };
  }

  function sceneInit() {
    try {
      var doc = $("scene-frame").contentDocument;
      sceneWin = $("scene-frame").contentWindow;
      if (!doc || !sceneWin || !sceneWin.Plotly) return false;
      gd = doc.querySelector(".plotly-graph-div");
      if (!gd || !gd.data || !gd._fullLayout) return false;
      Plotly = sceneWin.Plotly;
      gd.data.forEach(function (t, i) { if (t.name) idx[t.name] = i; });
      if (idx[TRACE.medGraft] === undefined || idx[TRACE.latGraft] === undefined) return false;
      base[TRACE.medGraft] = cacheGraft(TRACE.medGraft);
      base[TRACE.latGraft] = cacheGraft(TRACE.latGraft);
      var cam = (gd.layout.scene && gd.layout.scene.camera) || (gd._fullLayout.scene && gd._fullLayout.scene._scene && gd._fullLayout.scene._scene.getCamera && gd._fullLayout.scene._scene.getCamera());
      initialCamera = cam ? JSON.parse(JSON.stringify(cam)) : { eye: { x: 1.25, y: 1.25, z: 1.25 } };
      return true;
    } catch (e) {
      return false;
    }
  }

  function onSceneReady() {
    sceneReady = true;
    $("scene-loading").classList.add("is-hidden");
    applyCompartmentEmphasis();
    addFixationMarkers();
    setStatus("eval-status", "Study loaded · locked pose applied · compartment: " + activeComp + ".");
  }

  function waitForScene(tries) {
    if (sceneInit()) { onSceneReady(); return; }
    if (tries > 240) {
      $("scene-loading").textContent = "3D scene could not initialize (the Plotly library loads from cdn.plot.ly — check network access).";
      return;
    }
    setTimeout(function () { waitForScene(tries + 1); }, 250);
  }

  /* ---------- pose ---------- */

  function graftName(comp) { return comp === "medial" ? TRACE.medGraft : TRACE.latGraft; }

  function applyPoseNow() {
    rafPending = false;
    if (!sceneReady) return;
    var name = graftName(activeComp);
    var b = base[name];
    if (!b) return;
    // deltas relative to the pose baked into the exported scene (= locked pose)
    var dml = pose.ml - lockedPose.ml;
    var dap = pose.ap - lockedPose.ap;
    var dsi = pose.si - lockedPose.si;
    var ax = (pose.rx - lockedPose.rx) * Math.PI / 180;
    var ay = (pose.ry - lockedPose.ry) * Math.PI / 180;
    var az = (pose.rz - lockedPose.rz) * Math.PI / 180;
    var cx = Math.cos(ax), sx = Math.sin(ax);
    var cy = Math.cos(ay), sy = Math.sin(ay);
    var cz = Math.cos(az), sz = Math.sin(az);
    // R = Rz * Ry * Rx
    var r00 = cz * cy, r01 = cz * sy * sx - sz * cx, r02 = cz * sy * cx + sz * sx;
    var r10 = sz * cy, r11 = sz * sy * sx + cz * cx, r12 = sz * sy * cx - cz * sx;
    var r20 = -sy, r21 = cy * sx, r22 = cy * cx;
    var n = b.x.length;
    var X = new Array(n), Y = new Array(n), Z = new Array(n);
    for (var i = 0; i < n; i++) {
      var px = b.x[i] - b.cx, py = b.y[i] - b.cy, pz = b.z[i] - b.cz;
      X[i] = r00 * px + r01 * py + r02 * pz + b.cx + dml;
      Y[i] = r10 * px + r11 * py + r12 * pz + b.cy + dap;
      Z[i] = r20 * px + r21 * py + r22 * pz + b.cz + dsi;
    }
    Plotly.restyle(gd, { x: [X], y: [Y], z: [Z] }, [idx[name]]);
  }

  function schedulePose() {
    if (rafPending) return;
    rafPending = true;
    var done = false;
    var run = function () {
      if (done) return;
      done = true;
      applyPoseNow();
    };
    // rAF for smoothness; timer fallback because rAF is suspended in hidden tabs
    window.requestAnimationFrame(run);
    window.setTimeout(run, 90);
  }

  function setPoseInputs(p) {
    document.querySelectorAll("#pose-sliders input[data-pose]").forEach(function (el) {
      var k = el.getAttribute("data-pose");
      el.value = p[k];
      var lab = el.closest(".field").querySelector("[data-val]");
      if (lab) lab.textContent = fmt(p[k], k[0] === "r" ? 2 : 1) + (k[0] === "r" ? "°" : " mm");
    });
  }

  /* ---------- compartment / visibility / opacity ---------- */

  function applyCompartmentEmphasis() {
    if (!sceneReady) return;
    var op = parseFloat($("eval-opacity").value);
    var med = activeComp === "medial" ? op : op * 0.35;
    var lat = activeComp === "lateral" ? op : op * 0.35;
    Plotly.restyle(gd, { opacity: med }, [idx[TRACE.medGraft]]);
    Plotly.restyle(gd, { opacity: lat }, [idx[TRACE.latGraft]]);
  }

  function applyBones(visible) {
    if (!sceneReady) return;
    var v = visible ? true : "legendonly";
    var targets = [idx[TRACE.femur], idx[TRACE.tibia]].filter(function (i) { return i !== undefined; });
    if (targets.length) Plotly.restyle(gd, { visible: v }, targets);
  }

  /* ---------- tunnel entry pads + fixation geometry ---------- */

  var PAD_RANGE = 12; // ±mm, matches app sliders

  function padPos(padEl, mm) {
    return {
      left: ((mm.x + PAD_RANGE) / (2 * PAD_RANGE)) * 100 + "%",
      top: ((PAD_RANGE - mm.y) / (2 * PAD_RANGE)) * 100 + "%"
    };
  }

  function makePad(padId, pair) {
    var el = $(padId);
    if (!el) return;
    var dot = document.createElement("div");
    dot.className = "pad-dot" + (pair === "post" ? " pad-dot-post" : "");
    el.appendChild(dot);
    el._dot = dot;

    function fromEvent(ev) {
      var r = el.getBoundingClientRect();
      var fx = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
      var fy = Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height));
      var mmx = Math.round((fx * 2 * PAD_RANGE - PAD_RANGE) * 10) / 10;
      var mmy = Math.round((PAD_RANGE - fy * 2 * PAD_RANGE) * 10) / 10;
      offsets[pair] = { x: mmx, y: mmy };
      refreshEntryUI();
    }

    el.addEventListener("pointerdown", function (ev) {
      el.setPointerCapture(ev.pointerId);
      fromEvent(ev);
      function move(e2) { fromEvent(e2); }
      function up(e2) {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        try { el.releasePointerCapture(e2.pointerId); } catch (err) {}
      }
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
    });
  }

  function entryPoints() {
    var horns = S.horns_xyz_mm && S.horns_xyz_mm[activeComp];
    if (!horns) return null;
    var a = horns.anterior_xyz_mm, p = horns.posterior_xyz_mm;
    return {
      ant: [a[0] + offsets.ant.x, a[1] + offsets.ant.y, a[2]],
      post: [p[0] + offsets.post.x, p[1] + offsets.post.y, p[2]]
    };
  }

  function entrySeparation() {
    var e = entryPoints();
    if (!e) return null;
    var dx = e.ant[0] - e.post[0], dy = e.ant[1] - e.post[1], dz = e.ant[2] - e.post[2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  function addFixationMarkers() {
    var e = entryPoints();
    if (!e || markerIdx) return;
    var mk = function (name, pt, color, label) {
      return {
        type: "scatter3d", mode: "markers+text", name: name,
        x: [pt[0]], y: [pt[1]], z: [pt[2]],
        text: [label], textposition: "top center",
        marker: { size: 6, color: color, symbol: "diamond" },
        textfont: { color: color, size: 11 },
        visible: false, showlegend: false, hoverinfo: "name"
      };
    };
    Plotly.addTraces(gd, [
      mk("Anterior tunnel entry (demo)", e.ant, "#00d2ff", "A start"),
      mk("Posterior tunnel entry (demo)", e.post, "#ffb454", "P start")
    ]).then(function () {
      markerIdx = [gd.data.length - 2, gd.data.length - 1];
      refreshEntryUI();
    });
  }

  function refreshEntryUI() {
    ["eval", "fix"].forEach(function (tab) {
      ["ant", "post"].forEach(function (pair) {
        var pad = $("pad-" + tab + "-" + pair);
        if (pad && pad._dot) {
          var pos = padPos(pad, offsets[pair]);
          pad._dot.style.left = pos.left;
          pad._dot.style.top = pos.top;
        }
        var ro = $("readout-" + tab + "-" + pair);
        if (ro) ro.textContent = "X " + fmt(offsets[pair].x) + " mm · Y " + fmt(offsets[pair].y) + " mm";
      });
    });
    var sep = entrySeparation();
    $("entry-distance-value").textContent = sep === null ? "—" : fmt(sep) + " mm";
    if (sceneReady && markerIdx) {
      var e = entryPoints();
      if (e) {
        Plotly.restyle(gd, { x: [[e.ant[0]]], y: [[e.ant[1]]], z: [[e.ant[2]]] }, [markerIdx[0]]);
        Plotly.restyle(gd, { x: [[e.post[0]]], y: [[e.post[1]]], z: [[e.post[2]]] }, [markerIdx[1]]);
      }
    }
    fillFixMetrics();
  }

  /* ---------- fixation panel ---------- */

  function kv(k, v) {
    return "<div class=\"kv\"><span class=\"k\">" + k + "</span><span class=\"v\">" + v + "</span></div>";
  }

  function fillFixDetails() {
    var st = S.fixation_session_state || {};
    var antMode = document.querySelector("input[name=ant-root]:checked");
    antMode = antMode ? antMode.value : (st.anterior_mode || "Transtibial tunnel");
    var html = "";
    if (antMode === "Mini-open anchor") {
      html += kv("Anterior implant", st.anchor_implant || "All-suture anchor");
      html += kv("Anchor drill Ø", fmt(st.anchor_diameter_mm || 2.6) + " mm");
      html += kv("Anchor drill length", fmt(st.anchor_length_mm || 12) + " mm");
    } else {
      html += kv("Anterior tunnel Ø", fmt(st.ant_tunnel_diameter_mm || 6) + " mm");
      html += kv("Anterior tunnel length", fmt(st.ant_tunnel_length_mm || 32) + " mm");
      html += kv("Anterior tunnel angle", fmt(st.ant_tunnel_angle_deg || 28) + "°");
    }
    html += kv("Posterior tunnel Ø", fmt(st.post_tunnel_diameter_mm || 6) + " mm");
    html += kv("Posterior tunnel length", fmt(st.post_tunnel_length_mm || 34) + " mm");
    html += kv("Posterior tunnel angle", fmt(st.post_tunnel_angle_deg || 30) + "°");
    $("fix-detail-list").innerHTML = html;

    var bhtml = kv("Slot width", fmt(st.bridge_width_mm || 8) + " mm") +
      kv("Slot AP shift", fmt(st.bridge_ap_shift_mm || 0) + " mm") +
      kv("Slot ML shift", fmt(st.bridge_ml_shift_mm || 0) + " mm");
    $("bridge-detail-list").innerHTML = bhtml;
  }

  function fillFixMetrics() {
    var el = $("fix-metrics-list");
    if (!el) return;
    var sep = entrySeparation();
    var html = kv("Technique", technique);
    html += kv("Entry separation", sep === null ? "—" : fmt(sep) + " mm");
    html += kv("A start offset", fmt(offsets.ant.x) + ", " + fmt(offsets.ant.y) + " mm");
    html += kv("P start offset", fmt(offsets.post.x) + ", " + fmt(offsets.post.y) + " mm");
    html += kv("Compartment", activeComp);
    el.innerHTML = html;
  }

  function setTechnique(t) {
    technique = t;
    var soft = t === "Soft tissue";
    $("btn-soft-tissue").classList.toggle("btn-primary", soft);
    $("btn-soft-tissue").classList.toggle("btn-outline", !soft);
    $("btn-bone-bridge").classList.toggle("btn-primary", !soft);
    $("btn-bone-bridge").classList.toggle("btn-outline", soft);
    $("fix-root-group").classList.toggle("is-hidden", !soft);
    $("fix-bridge-group").classList.toggle("is-hidden", soft);
    setStatus("fix-status", soft
      ? "Soft tissue / bone plug fixation — root options restored from saved session."
      : "Bone bridge technique — slot options shown (saved session defaults).");
    fillFixMetrics();
  }

  /* ---------- tabs ---------- */

  function activateTab(tab) {
    document.querySelectorAll(".demo-tab").forEach(function (b) {
      var on = b.getAttribute("data-tab") === tab;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    ["eval", "mod", "fix"].forEach(function (t) {
      var on = t === tab;
      var l = $("left-" + t), r = $("right-" + t);
      if (l) l.classList.toggle("is-hidden", !on);
      if (r) r.classList.toggle("is-hidden", !on);
    });
    $("workspace").setAttribute("data-active-tab", tab);

    var isMod = tab === "mod";
    $("scene-host").classList.toggle("is-hidden", isMod);
    $("editor-host").classList.toggle("is-hidden", !isMod);
    if (isMod && !editorLoaded) {
      editorLoaded = true;
      var fr = $("editor-frame");
      $("editor-loading").classList.remove("is-hidden");
      fr.addEventListener("load", function () {
        $("editor-loading").classList.add("is-hidden");
      }, { once: true });
      fr.src = fr.getAttribute("data-src");
    }

    var mode = $("mode-line");
    if (tab === "eval") mode.textContent = "Mode: Evaluation · precomputed run · axis X=ML, Y=AP, Z=SI";
    if (tab === "mod") mode.textContent = "Mode: Modification · embedded Gao25 editor · axis X=ML, Y=AP, Z=SI";
    if (tab === "fix") mode.textContent = "Mode: Fixation · demo overlays · axis X=ML, Y=AP, Z=SI";

    if (sceneReady && markerIdx) {
      Plotly.restyle(gd, { visible: tab === "fix" }, markerIdx);
    }
  }

  /* ---------- misc ---------- */

  function setStatus(id, msg) {
    var el = $(id);
    if (el) el.textContent = msg;
  }

  function resetCamera() {
    if (!sceneReady) return;
    Plotly.relayout(gd, { "scene.camera": JSON.parse(JSON.stringify(initialCamera)) });
  }

  /* ---------- boot ---------- */

  function initFromStudy() {
    var lp = S.locked_eval_pose || S.eval_pose || {};
    lockedPose = {
      ap: lp.ap_shift_mm || 0, ml: lp.ml_shift_mm || 0, si: lp.si_shift_mm || 0,
      rx: lp.rotation_x_deg || 0, ry: lp.rotation_y_deg || 0, rz: lp.rotation_z_deg || 0
    };
    pose = Object.assign({}, lockedPose);
    setPoseInputs(pose);

    var o = S.tunnel_entry_offsets_mm || {};
    offsets = {
      ant: { x: o.anterior_x_mm || 0, y: o.anterior_y_mm || 0 },
      post: { x: o.posterior_x_mm || 0, y: o.posterior_y_mm || 0 }
    };
    offsets0 = JSON.parse(JSON.stringify(offsets));

    activeComp = S.planner_active_compartment === "lateral" ? "lateral" : "medial";
    $("eval-compartment").value = activeComp;

    var st = S.fixation_session_state || {};
    var antRadio = document.querySelector("input[name=ant-root][value=\"" + (st.anterior_mode || "Transtibial tunnel") + "\"]");
    if (antRadio) antRadio.checked = true;

    fillStudy();
    fillMetrics();
    fillFixDetails();
    fillFixMetrics();
    refreshEntryUI();
  }

  function wire() {
    document.querySelectorAll(".demo-tab").forEach(function (b) {
      b.addEventListener("click", function () { activateTab(b.getAttribute("data-tab")); });
    });

    $("eval-compartment").addEventListener("change", function () {
      activeComp = this.value;
      pose = Object.assign({}, lockedPose);
      setPoseInputs(pose);
      applyCompartmentEmphasis();
      refreshEntryUI();
      setStatus("eval-status", "Active compartment: " + activeComp + " · pose sliders reset to locked pose.");
    });

    document.querySelectorAll("#pose-sliders input[data-pose]").forEach(function (el) {
      el.addEventListener("input", function () {
        var k = el.getAttribute("data-pose");
        pose[k] = parseFloat(el.value);
        var lab = el.closest(".field").querySelector("[data-val]");
        if (lab) lab.textContent = fmt(pose[k], k[0] === "r" ? 2 : 1) + (k[0] === "r" ? "°" : " mm");
        schedulePose();
        setStatus("eval-status", "Adjusting " + activeComp + " graft pose (demo transform — contact metrics recompute in the desktop app).");
      });
    });

    $("eval-show-bones").addEventListener("change", function () {
      applyBones(this.checked);
      var fb = $("fix-show-bones"); if (fb) fb.checked = this.checked;
    });
    $("fix-show-bones").addEventListener("change", function () {
      applyBones(this.checked);
      var eb = $("eval-show-bones"); if (eb) eb.checked = this.checked;
    });

    $("eval-opacity").addEventListener("input", function () {
      $("eval-opacity-val").textContent = fmt(this.value, 2);
      applyCompartmentEmphasis();
    });
    $("fix-opacity").addEventListener("input", function () {
      $("fix-opacity-val").textContent = fmt(this.value, 2);
      $("eval-opacity").value = this.value;
      $("eval-opacity-val").textContent = fmt(this.value, 2);
      applyCompartmentEmphasis();
    });

    $("contact-threshold").addEventListener("input", function () {
      $("contact-threshold-val").textContent = fmt(this.value, 1);
    });

    $("btn-load-study").addEventListener("click", function () {
      pose = Object.assign({}, lockedPose);
      setPoseInputs(pose);
      schedulePose();
      resetCamera();
      setStatus("eval-status", "Study reloaded · locked pose + camera restored.");
    });

    $("btn-optimize").addEventListener("click", function () {
      var btn = this;
      btn.disabled = true;
      var prev = btn.textContent;
      btn.textContent = "Optimizing…";
      setTimeout(function () {
        pose = Object.assign({}, lockedPose);
        setPoseInputs(pose);
        schedulePose();
        btn.disabled = false;
        btn.textContent = prev;
        setStatus("eval-status", "Optimized placement restored (precomputed pose-optimizer result for this study).");
      }, 550);
    });

    $("btn-lock-pose").addEventListener("click", function () {
      this.classList.toggle("is-selected");
      var locked = this.classList.contains("is-selected");
      setStatus("eval-status", locked
        ? "Meniscus / root position locked (as in saved study)."
        : "Meniscus / root position unlocked — sliders adjust the graft.");
    });

    $("btn-soft-tissue").addEventListener("click", function () { setTechnique("Soft tissue"); });
    $("btn-bone-bridge").addEventListener("click", function () { setTechnique("Bone bridge"); });

    document.querySelectorAll("input[name=ant-root]").forEach(function (r) {
      r.addEventListener("change", fillFixDetails);
    });

    $("btn-reset-drag").addEventListener("click", function () {
      offsets = JSON.parse(JSON.stringify(offsets0));
      refreshEntryUI();
      setStatus("fix-status", "Start points reset to saved session values.");
    });

    $("bridge-length").addEventListener("input", function () {
      $("bridge-length-val").textContent = fmt(this.value, 1);
    });
    $("bridge-depth").addEventListener("input", function () {
      $("bridge-depth-val").textContent = fmt(this.value, 1);
    });

    makePad("pad-eval-ant", "ant");
    makePad("pad-eval-post", "post");
    makePad("pad-fix-ant", "ant");
    makePad("pad-fix-post", "post");
  }

  // Debug/testing handle (no UI impact)
  window.__matDemo = {
    status: function () {
      return {
        sceneReady: sceneReady,
        medBase: !!base[TRACE.medGraft] && base[TRACE.medGraft].x.length,
        latBase: !!base[TRACE.latGraft] && base[TRACE.latGraft].x.length,
        pose: Object.assign({}, pose),
        activeComp: activeComp
      };
    },
    applyNow: function () { applyPoseNow(); }
  };

  fetch("demo/study.json")
    .then(function (r) { return r.json(); })
    .then(function (data) {
      S = data;
      initFromStudy();
      wire();
      waitForScene(0);
    })
    .catch(function () {
      setStatus("eval-status", "Could not load demo study data (demo/study.json).");
    });
})();
