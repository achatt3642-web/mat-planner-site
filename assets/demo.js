/* MAT Planner web demo — drives the three planning tabs.
   Center viewports are the app's real Viewer V2 client (three.js) running against
   a static snapshot API (see demo/v2/viewer.html shim). Side panels talk to the
   viewers over the same postMessage bridge the desktop app uses:
     mat_v2_eval_pose_set / mat_v2_tunnel_offsets_set / mat_v2_fix_technique_set
   and receive mat_v2_fix_metrics / mat_v2_opening_metrics back.
   Axis contract: X=ML, Y=AP, Z=SI. */

(function () {
  "use strict";

  var S = null; // study.json payload
  var pose = { ap: 0, ml: 0, si: 0, rx: 0, ry: 0, rz: 0 };
  var lockedPose = { ap: 0, ml: 0, si: 0, rx: 0, ry: 0, rz: 0 };
  var offsets = { ant: { x: 0, y: 0 }, post: { x: 0, y: 0 } };
  var offsets0 = { ant: { x: 0, y: 0 }, post: { x: 0, y: 0 } };
  var activeComp = "medial";
  var technique = "Soft tissue";
  var activeTab = "eval";
  var fixLoaded = false;
  var editorLoaded = false;

  function $(id) { return document.getElementById(id); }
  function fmt(v, dp) { return Number(v).toFixed(dp === undefined ? 1 : dp); }

  /* ---------- viewer access ---------- */

  function viewerFrame(tab) {
    return tab === "fix" ? $("frame-fix") : $("frame-eval");
  }

  function loadedViewerWins() {
    var wins = [];
    var fe = $("frame-eval");
    if (fe && fe.contentWindow) wins.push(fe.contentWindow);
    var ff = $("frame-fix");
    if (fixLoaded && ff && ff.contentWindow) wins.push(ff.contentWindow);
    return wins;
  }

  function post(win, type, payload) {
    if (!win) return;
    try { win.postMessage({ type: type, payload: payload }, "*"); } catch (e) {}
  }

  function postPose() {
    post(viewerFrame("eval").contentWindow, "mat_v2_eval_pose_set", {
      ap_shift_mm: pose.ap, ml_shift_mm: pose.ml, si_shift_mm: pose.si,
      rotation_x_deg: pose.rx, rotation_y_deg: pose.ry,
      rotation_z_deg: pose.rz, rotation_about_si_deg: pose.rz
    });
  }

  function postOffsets() {
    loadedViewerWins().forEach(function (w) {
      post(w, "mat_v2_tunnel_offsets_set", {
        anterior_x_mm: offsets.ant.x, anterior_y_mm: offsets.ant.y,
        posterior_x_mm: offsets.post.x, posterior_y_mm: offsets.post.y
      });
    });
  }

  function postTechnique() {
    var ff = $("frame-fix");
    if (!fixLoaded || !ff) return;
    post(ff.contentWindow, "mat_v2_fix_technique_set", {
      technique: technique,
      bridge_depth_mm: parseFloat($("bridge-depth").value),
      bridge_length_adjust_mm: parseFloat($("bridge-length").value)
    });
  }

  function eachViewerDoc(fn) {
    ["frame-eval", "frame-fix"].forEach(function (id) {
      if (id === "frame-fix" && !fixLoaded) return;
      var fr = $(id);
      try {
        var doc = fr && fr.contentDocument;
        if (doc && doc.getElementById("compartment")) fn(doc, fr.contentWindow);
      } catch (e) {}
    });
  }

  function setViewerBones(visible) {
    eachViewerDoc(function (doc) {
      var f = doc.getElementById("chkFemur");
      var t = doc.getElementById("chkTibia");
      var changed = false;
      if (f && f.checked !== visible) { f.checked = visible; changed = true; }
      if (t && t.checked !== visible) { t.checked = visible; changed = true; }
      if (changed) {
        var btn = doc.getElementById("btnLoadScene");
        if (btn) btn.click();
      }
    });
  }

  function switchViewerCompartment(comp) {
    eachViewerDoc(function (doc, win) {
      var sel = doc.getElementById("compartment");
      if (!sel) return;
      sel.value = comp;
      win.__matDemoLoadOnce = true; // shim clicks "Load meshes" after serving bootstrap
      var b = doc.getElementById("btnBootstrap");
      if (b) b.click();
    });
  }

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
    f.appendChild(chip("Scaffold <b>" + (S.scaffold_predictor_version || "v11") + "</b> · Viewer <b>V2</b> (three.js)"));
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

  /* ---------- entry pads ---------- */

  var PAD_RANGE = 12;

  function padPos(mm) {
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
      offsets[pair] = {
        x: Math.round((fx * 2 * PAD_RANGE - PAD_RANGE) * 10) / 10,
        y: Math.round((PAD_RANGE - fy * 2 * PAD_RANGE) * 10) / 10
      };
      refreshEntryUI();
      postOffsets();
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

  function entrySeparation() {
    var horns = S.horns_xyz_mm && S.horns_xyz_mm[activeComp];
    if (!horns) return null;
    var a = horns.anterior_xyz_mm, p = horns.posterior_xyz_mm;
    var e1 = [a[0] + offsets.ant.x, a[1] + offsets.ant.y, a[2]];
    var e2 = [p[0] + offsets.post.x, p[1] + offsets.post.y, p[2]];
    var dx = e1[0] - e2[0], dy = e1[1] - e2[1], dz = e1[2] - e2[2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  function refreshEntryUI() {
    ["eval", "fix"].forEach(function (tab) {
      ["ant", "post"].forEach(function (pair) {
        var pad = $("pad-" + tab + "-" + pair);
        if (pad && pad._dot) {
          var pos = padPos(offsets[pair]);
          pad._dot.style.left = pos.left;
          pad._dot.style.top = pos.top;
        }
        var ro = $("readout-" + tab + "-" + pair);
        if (ro) ro.textContent = "X " + fmt(offsets[pair].x) + " mm · Y " + fmt(offsets[pair].y) + " mm";
      });
    });
    var sep = entrySeparation();
    $("entry-distance-value").textContent = sep === null ? "—" : fmt(sep) + " mm";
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

    $("bridge-detail-list").innerHTML =
      kv("Slot width", fmt(st.bridge_width_mm || 8) + " mm") +
      kv("Slot AP shift", fmt(st.bridge_ap_shift_mm || 0) + " mm") +
      kv("Slot ML shift", fmt(st.bridge_ml_shift_mm || 0) + " mm");
  }

  var lastViewerFixMetrics = null;

  function prettyKey(k) {
    return String(k).replace(/_mm$/, " (mm)").replace(/_deg$/, " (°)").replace(/_/g, " ");
  }

  function fillFixMetrics() {
    var el = $("fix-metrics-list");
    if (!el) return;
    var html = kv("Technique", technique);
    var sep = entrySeparation();
    html += kv("Entry separation", sep === null ? "—" : fmt(sep) + " mm");
    html += kv("A start offset", fmt(offsets.ant.x) + ", " + fmt(offsets.ant.y) + " mm");
    html += kv("P start offset", fmt(offsets.post.x) + ", " + fmt(offsets.post.y) + " mm");
    if (lastViewerFixMetrics) {
      var keys = Object.keys(lastViewerFixMetrics).filter(function (k) {
        return typeof lastViewerFixMetrics[k] === "number" && isFinite(lastViewerFixMetrics[k]);
      }).slice(0, 6);
      keys.forEach(function (k) {
        html += kv(prettyKey(k), fmt(lastViewerFixMetrics[k], 1));
      });
    }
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
    postTechnique();
    setStatus("fix-status", soft
      ? "Soft tissue / bone plug fixation — root options restored from saved session."
      : "Bone bridge technique — slot options sent to Viewer V2.");
    fillFixMetrics();
  }

  /* ---------- pose sliders ---------- */

  function setPoseInputs(p) {
    document.querySelectorAll("#pose-sliders input[data-pose]").forEach(function (el) {
      var k = el.getAttribute("data-pose");
      el.value = p[k];
      var lab = el.closest(".field").querySelector("[data-val]");
      if (lab) lab.textContent = fmt(p[k], k[0] === "r" ? 2 : 1) + (k[0] === "r" ? "°" : " mm");
    });
  }

  /* ---------- tabs ---------- */

  function activateTab(tab) {
    activeTab = tab;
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
      $("host-" + t).classList.toggle("is-hidden", !on);
    });
    $("workspace").setAttribute("data-active-tab", tab);

    if (tab === "mod" && !editorLoaded) {
      editorLoaded = true;
      var fr = $("editor-frame");
      $("loading-mod").classList.remove("is-hidden");
      fr.addEventListener("load", function () {
        $("loading-mod").classList.add("is-hidden");
      }, { once: true });
      fr.src = fr.getAttribute("data-src");
    }
    if (tab === "fix" && !fixLoaded) {
      fixLoaded = true;
      var ff = $("frame-fix");
      $("loading-fix").classList.remove("is-hidden");
      ff.addEventListener("load", function () {
        $("loading-fix").classList.add("is-hidden");
        setTimeout(function () {
          if (activeComp !== "medial") switchViewerCompartment(activeComp);
          postOffsets();
          postTechnique();
        }, 900);
      }, { once: true });
      ff.src = ff.getAttribute("data-src");
    }

    var mode = $("mode-line");
    if (tab === "eval") mode.textContent = "Mode: Evaluation · Viewer V2 · API static demo snapshot · axis X=ML, Y=AP, Z=SI";
    if (tab === "mod") mode.textContent = "Mode: Modification · Viewer V2 · embedded Gao25 editor · axis X=ML, Y=AP, Z=SI";
    if (tab === "fix") mode.textContent = "Mode: Fixation · Viewer V2 · API static demo snapshot · axis X=ML, Y=AP, Z=SI";
  }

  /* ---------- misc ---------- */

  function setStatus(id, msg) {
    var el = $(id);
    if (el) el.textContent = msg;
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

    var fe = $("frame-eval");
    fe.addEventListener("load", function () {
      $("loading-eval").classList.add("is-hidden");
      setTimeout(function () {
        postOffsets();
        setStatus("eval-status", "Viewer V2 started · study auto-bootstrapped · compartment: " + activeComp + ".");
      }, 900);
    }, { once: true });

    $("eval-compartment").addEventListener("change", function () {
      activeComp = this.value;
      pose = Object.assign({}, lockedPose);
      setPoseInputs(pose);
      switchViewerCompartment(activeComp);
      refreshEntryUI();
      fillFixMetrics();
      setStatus("eval-status", "Active compartment: " + activeComp + " · viewer re-bootstrapped from snapshot.");
    });

    document.querySelectorAll("#pose-sliders input[data-pose]").forEach(function (el) {
      el.addEventListener("input", function () {
        var k = el.getAttribute("data-pose");
        pose[k] = parseFloat(el.value);
        var lab = el.closest(".field").querySelector("[data-val]");
        if (lab) lab.textContent = fmt(pose[k], k[0] === "r" ? 2 : 1) + (k[0] === "r" ? "°" : " mm");
        postPose();
        setStatus("eval-status", "Pose preview streaming to Viewer V2 (client-side rigid re-pose in this demo).");
      });
    });

    $("eval-show-bones").addEventListener("change", function () {
      setViewerBones(this.checked);
      var fb = $("fix-show-bones"); if (fb) fb.checked = this.checked;
    });
    $("fix-show-bones").addEventListener("change", function () {
      setViewerBones(this.checked);
      var eb = $("eval-show-bones"); if (eb) eb.checked = this.checked;
    });

    $("btn-load-study").addEventListener("click", function () {
      pose = Object.assign({}, lockedPose);
      setPoseInputs(pose);
      postPose();
      eachViewerDoc(function (doc) {
        var b = doc.getElementById("btnViewReset");
        if (b) b.click();
      });
      setStatus("eval-status", "Study reloaded · locked pose sent to viewer · camera reset.");
    });

    $("btn-optimize").addEventListener("click", function () {
      var btn = this;
      btn.disabled = true;
      var prev = btn.textContent;
      btn.textContent = "Optimizing…";
      setTimeout(function () {
        pose = Object.assign({}, lockedPose);
        setPoseInputs(pose);
        postPose();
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
      postOffsets();
      setStatus("fix-status", "Start points reset to saved session values.");
    });

    $("bridge-length").addEventListener("input", function () {
      $("bridge-length-val").textContent = fmt(this.value, 1);
      postTechnique();
    });
    $("bridge-depth").addEventListener("input", function () {
      $("bridge-depth-val").textContent = fmt(this.value, 1);
      postTechnique();
    });

    makePad("pad-eval-ant", "ant");
    makePad("pad-eval-post", "post");
    makePad("pad-fix-ant", "ant");
    makePad("pad-fix-post", "post");

    // Metrics stream back from Viewer V2 (same messages the desktop app consumes).
    window.addEventListener("message", function (ev) {
      var d = ev && ev.data;
      if (!d || typeof d !== "object") return;
      var t = String(d.type || "");
      if (t === "mat_v2_fix_metrics" || t === "mat_v2_opening_metrics") {
        if (d.payload && typeof d.payload === "object") {
          lastViewerFixMetrics = Object.assign(lastViewerFixMetrics || {}, d.payload);
          fillFixMetrics();
        }
      }
    });
  }

  // Debug/testing handle (no UI impact)
  window.__matDemo = {
    status: function () {
      return { tab: activeTab, comp: activeComp, pose: Object.assign({}, pose), offsets: JSON.parse(JSON.stringify(offsets)), fixLoaded: fixLoaded, editorLoaded: editorLoaded };
    }
  };

  fetch("demo/study.json")
    .then(function (r) { return r.json(); })
    .then(function (data) {
      S = data;
      initFromStudy();
      wire();
    })
    .catch(function () {
      setStatus("eval-status", "Could not load demo study data (demo/study.json).");
    });
})();
