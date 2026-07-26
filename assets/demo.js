/* MAT Planner web demo — drives the three planning tabs.
   This is a direct port of the desktop app's browser glue (app_gradio.py):
   same widget wrap ids, same data-wrap/data-delta stepper protocol, same
   postMessage bridge to Viewer V2, same metric span ids. The V2 viewports are
   the app's real client running on a static snapshot API (demo/v2/viewer.html).
   Axis contract: X=ML, Y=AP, Z=SI. */

(function () {
  "use strict";

  var S = null; // study.json
  var offsets0 = { ax: -3.5, ay: -2.0, px: -4.5, py: -0.5 };
  var fixLoaded = false;
  var editorLoaded = false;

  function $(id) { return document.getElementById(id); }

  /* ---------- ported Gradio-glue helpers ---------- */

  function findSliderInputByWrapId(wrapId) {
    var wrap = $(String(wrapId || "").trim());
    if (!wrap) return null;
    return wrap.querySelector("input[type='range']") || wrap.querySelector("input[type='number']") || wrap.querySelector("input");
  }
  function readSliderValueFromWrap(wrapId, fallback) {
    var inp = findSliderInputByWrapId(wrapId);
    if (!inp) return fallback;
    var v = Number(inp.value);
    return isFinite(v) ? v : fallback;
  }
  function readCheckboxValueFromWrap(wrapId, fallback) {
    var wrap = $(String(wrapId || "").trim());
    if (!wrap) return !!fallback;
    var cb = wrap.querySelector("input[type='checkbox']");
    if (!cb) return !!fallback;
    return !!cb.checked;
  }
  function readRadioValueFromWrap(wrapId, fallback) {
    var wrap = $(wrapId);
    if (!wrap) return String(fallback || "");
    var checked = wrap.querySelector("input[type='radio']:checked");
    if (checked && String(checked.value || "").trim()) return String(checked.value).trim();
    return String(fallback || "");
  }
  function readHiddenValue(id, fallback) {
    var el = $(id);
    if (!el) return fallback;
    return String(el.value || "").trim() || fallback;
  }
  function isEvalPoseLockEnabled() {
    return readCheckboxValueFromWrap("mat_eval_lock_pose_state", false);
  }
  function isEvalPoseWrapId(wrapId) {
    var key = String(wrapId || "").trim();
    return key === "mat_eval_ap_shift" || key === "mat_eval_ml_shift" || key === "mat_eval_si_shift" ||
      key === "mat_eval_rot_x" || key === "mat_eval_rot_y" || key === "mat_eval_rot_z";
  }
  function applySliderDelta(wrapId, delta) {
    if (isEvalPoseLockEnabled() && isEvalPoseWrapId(wrapId)) return;
    var inp = findSliderInputByWrapId(wrapId);
    if (!inp) return;
    var cur = Number(inp.value || 0);
    var lo = Number(inp.min), hi = Number(inp.max);
    var nxt = cur + Number(delta || 0);
    if (isFinite(lo)) nxt = Math.max(lo, nxt);
    if (isFinite(hi)) nxt = Math.min(hi, nxt);
    nxt = Math.round(nxt * 1000) / 1000;
    inp.value = String(nxt);
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /* ---------- viewer bridge (ported) ---------- */

  function findViewerFrameByMode(mode) {
    var m = String(mode || "").toLowerCase();
    if (m === "eval") return $("frame-eval");
    if (m === "fix") return fixLoaded ? $("frame-fix") : null;
    return null;
  }
  function postMessageToViewer(mode, type, payload) {
    var frame = findViewerFrameByMode(mode);
    if (!frame || !frame.contentWindow) return false;
    try {
      frame.contentWindow.postMessage({ type: type, payload: payload }, "*");
      return true;
    } catch (e) { return false; }
  }

  // Poll the viewer's own status line until its scene is settled, then run cb.
  // Replaces load-event timing: works whether the iframe finished loading before
  // or after our script ran, and regardless of how long bootstrap/mesh fetches take.
  var SETTLED_RE = /Auto init complete|Meshes loaded|Preview OK|Bootstrap OK/;
  function whenViewerSettled(mode, cb) {
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (tries > 240) { clearInterval(timer); return; } // ~72s cap
      try {
        var frame = mode === "fix" ? $("frame-fix") : $("frame-eval");
        var doc = frame && frame.contentDocument;
        var st = doc && doc.getElementById("status");
        if (st && SETTLED_RE.test(String(st.textContent || ""))) {
          clearInterval(timer);
          cb();
          setTimeout(cb, 1500); // idempotent re-push, belt and braces
        }
      } catch (e) {}
    }, 300);
  }

  function pushInitialViewerState(mode) {
    pushTunnelOffsetsFrom(mode === "fix" ? "fix" : "eval", true);
    boneVisKeys[mode] = "";
    pushBoneVisibilityToViewer(mode);
    if (mode === "fix") {
      postFixTechnique();
      // Pose sync (app parity: only the fixation viewer, and only under pose
      // lock). The preview response carries centerline-derived root endpoints,
      // which places the tunnel opening rings at the graft's true root ends.
      if (isEvalPoseLockEnabled()) pushEvalPoseFromLeftSliders(true);
    }
  }

  function pushEvalPoseFromLeftSliders(force) {
    if (!force && isEvalPoseLockEnabled()) return;
    var payload = {
      ap_shift_mm: readSliderValueFromWrap("mat_eval_ap_shift", 0),
      ml_shift_mm: readSliderValueFromWrap("mat_eval_ml_shift", 0),
      si_shift_mm: readSliderValueFromWrap("mat_eval_si_shift", 0),
      rotation_x_deg: readSliderValueFromWrap("mat_eval_rot_x", 0),
      rotation_y_deg: readSliderValueFromWrap("mat_eval_rot_y", 0),
      rotation_z_deg: readSliderValueFromWrap("mat_eval_rot_z", 0),
      rotation_about_si_deg: readSliderValueFromWrap("mat_eval_rot_z", 0),
      client_ts: Date.now()
    };
    postMessageToViewer("eval", "mat_v2_eval_pose_set", payload);
    if (isEvalPoseLockEnabled()) {
      postMessageToViewer("fix", "mat_v2_eval_pose_set", payload);
    }
  }

  /* tunnel offsets: shared across eval/fix pads, broadcast to both viewers */

  function tunnelOffsetPayloadFromPrefix(prefix) {
    var p = prefix === "fix" ? "mat_fix" : "mat_eval";
    return {
      anterior_x_mm: readSliderValueFromWrap(p + "_ant_entry_x", 0),
      anterior_y_mm: readSliderValueFromWrap(p + "_ant_entry_y", 0),
      posterior_x_mm: readSliderValueFromWrap(p + "_post_entry_x", 0),
      posterior_y_mm: readSliderValueFromWrap(p + "_post_entry_y", 0),
      client_ts: Date.now()
    };
  }
  function mirrorTunnelOffsetsToPrefix(prefix, o) {
    var p = prefix === "fix" ? "mat_fix" : "mat_eval";
    [["_ant_entry_x", o.anterior_x_mm], ["_ant_entry_y", o.anterior_y_mm], ["_post_entry_x", o.posterior_x_mm], ["_post_entry_y", o.posterior_y_mm]].forEach(function (kv) {
      var inp = findSliderInputByWrapId(p + kv[0]);
      if (inp && Number(inp.value) !== Number(kv[1])) inp.value = String(kv[1]);
    });
  }
  function pushTunnelOffsetsFrom(prefix, forceBroadcast) {
    var local = tunnelOffsetPayloadFromPrefix(prefix);
    mirrorTunnelOffsetsToPrefix("eval", local);
    mirrorTunnelOffsetsToPrefix("fix", local);
    postMessageToViewer("eval", "mat_v2_tunnel_offsets_set", local);
    postMessageToViewer("fix", "mat_v2_tunnel_offsets_set", local);
  }

  /* bone visibility (ported: 20ms debounce + key dedupe per mode) */

  var boneVisTimers = {}, boneVisKeys = {};
  function pushBoneVisibilityToViewer(mode) {
    var p = mode === "fix" ? "mat_fix" : "mat_eval";
    var payload = {
      show_femur_bone: readCheckboxValueFromWrap(p + "_show_femur", true),
      show_tibia_bone: readCheckboxValueFromWrap(p + "_show_tibia", true),
      show_contralateral_meniscus: readCheckboxValueFromWrap(p + "_show_contralateral_meniscus", false),
      client_ts: Date.now()
    };
    var key = (payload.show_femur_bone ? "1" : "0") + "|" + (payload.show_tibia_bone ? "1" : "0") + "|" + (payload.show_contralateral_meniscus ? "1" : "0");
    if (boneVisKeys[mode] === key) return;
    if (postMessageToViewer(mode, "mat_v2_eval_bone_visibility_set", payload)) boneVisKeys[mode] = key;
  }
  function bindBoneVisibility(mode) {
    var p = mode === "fix" ? "mat_fix" : "mat_eval";
    ["_show_femur", "_show_tibia", "_show_contralateral_meniscus"].forEach(function (sfx) {
      var wrap = $(p + sfx);
      if (!wrap) return;
      wrap.addEventListener("input", function () {
        if (boneVisTimers[mode]) clearTimeout(boneVisTimers[mode]);
        boneVisTimers[mode] = setTimeout(function () {
          pushBoneVisibilityToViewer(mode);
          if (mode === "fix") postFixTechnique();
        }, 20);
      }, true);
    });
  }

  /* ---------- fixation metrics panel (ported verbatim semantics) ---------- */

  function fmtMetric(v, unit) {
    var n = Number(v);
    if (!isFinite(n)) return "--";
    return n.toFixed(1) + String(unit || "");
  }
  function setFixMetricText(id, txt) {
    var el = $(id);
    if (el) el.textContent = String(txt || "--");
  }
  function setDisplayById(id, show) {
    var el = $(id);
    if (el) el.style.display = show ? "" : "none";
  }
  function isTranstibialAnteriorMode(rawMode) {
    return String(rawMode || "").trim().toLowerCase().indexOf("transtibial") === 0;
  }
  function setFixMetricMode(technique, anteriorMode) {
    var tech = String(technique || "").toLowerCase();
    var isBridge = tech.indexOf("bone bridge") === 0;
    var showAnteriorTunnel = !isBridge && isTranstibialAnteriorMode(anteriorMode);
    setDisplayById("mat_fix_tunnel_metrics", !isBridge);
    setDisplayById("mat_fix_bridge_metrics", isBridge);
    setDisplayById("mat_fix_ant_tunnel_metrics", showAnteriorTunnel);
  }
  function applyFixMetricPayload(payload) {
    var p = payload && typeof payload === "object" ? payload : {};
    var metricAnteriorMode = String(p.anterior_mode || readRadioValueFromWrap("mat_fix_anterior_mode", "Transtibial tunnel"));
    setFixMetricMode(p.technique || "Soft tissue", metricAnteriorMode);
    var ant = p.anterior && typeof p.anterior === "object" ? p.anterior : {};
    var post = p.posterior && typeof p.posterior === "object" ? p.posterior : {};
    setFixMetricText("mat_fix_ant_len", fmtMetric(ant.length_mm, " mm"));
    setFixMetricText("mat_fix_ant_ang", fmtMetric(ant.angle_deg, "°"));
    setFixMetricText("mat_fix_ant_tt", String(ant.distance_to_tubercle_text || fmtMetric(ant.distance_to_tubercle_mm, " mm")));
    setFixMetricText("mat_fix_ant_jl", fmtMetric(ant.distance_to_joint_line_mm, " mm"));
    setFixMetricText("mat_fix_post_len", fmtMetric(post.length_mm, " mm"));
    setFixMetricText("mat_fix_post_ang", fmtMetric(post.angle_deg, "°"));
    setFixMetricText("mat_fix_post_tt", String(post.distance_to_tubercle_text || fmtMetric(post.distance_to_tubercle_mm, " mm")));
    setFixMetricText("mat_fix_post_jl", fmtMetric(post.distance_to_joint_line_mm, " mm"));
    var bridge = p.bridge && typeof p.bridge === "object" ? p.bridge : {};
    setFixMetricText("mat_fix_bridge_len", fmtMetric(bridge.slot_length_mm, " mm"));
    setFixMetricText("mat_fix_bridge_depth_val", fmtMetric(bridge.slot_depth_mm, " mm"));
    setFixMetricText("mat_fix_pts_deg", fmtMetric(p.posterior_tibial_slope_deg, "°"));
    setFixMetricText("mat_fix_pts_deg_bridge", fmtMetric(p.posterior_tibial_slope_deg, "°"));
    var stickyTech = readHiddenValue("mat_fix_technique_state", p.technique || "Soft tissue");
    var stickyAnteriorMode = readRadioValueFromWrap("mat_fix_anterior_mode", metricAnteriorMode);
    setFixMetricMode(stickyTech, stickyAnteriorMode);
  }
  function applyEvalEntryMetricPayload(payload) {
    var p = payload && typeof payload === "object" ? payload : {};
    setFixMetricText("mat_eval_ant_spine_dist", fmtMetric(p.anterior_distance_to_ipsi_spine_mm, " mm"));
    setFixMetricText("mat_eval_post_spine_dist", fmtMetric(p.posterior_distance_to_ipsi_spine_mm, " mm"));
  }
  function bindFixMetricBridge() {
    window.addEventListener("message", function (ev) {
      var d = ev && ev.data;
      if (!d || typeof d !== "object") return;
      var t = String(d.type || "");
      if (t === "mat_v2_fix_metrics") { applyFixMetricPayload(d.payload || {}); return; }
      if (t === "mat_v2_opening_metrics") { applyEvalEntryMetricPayload(d.payload || {}); }
    });
  }

  /* ---------- pads (ported binder) ---------- */

  function bindTunnelEntryPadButtons(hostId, prefix) {
    var host = $(hostId);
    if (!host) return;
    host.addEventListener("click", function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest("button[data-wrap][data-delta]") : null;
      if (!btn) return;
      ev.preventDefault();
      var wrapId = String(btn.getAttribute("data-wrap") || "").trim();
      var delta = Number(btn.getAttribute("data-delta") || 0);
      if (!wrapId || !isFinite(delta)) return;
      applySliderDelta(wrapId, delta);
      pushTunnelOffsetsFrom(prefix);
    }, true);
  }
  function bindEvalPosePadButtons() {
    var host = $("mat_eval_pose_pad");
    if (!host) return;
    host.addEventListener("click", function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest("button[data-wrap][data-delta]") : null;
      if (!btn) return;
      ev.preventDefault();
      var wrapId = String(btn.getAttribute("data-wrap") || "").trim();
      var delta = Number(btn.getAttribute("data-delta") || 0);
      if (!wrapId || !isFinite(delta)) return;
      applySliderDelta(wrapId, delta);
      setTimeout(function () { pushEvalPoseFromLeftSliders(false); }, 0);
    }, true);
  }

  /* ---------- pose lock (mirrors app label/behavior) ---------- */

  function applyPoseLockUi() {
    var locked = isEvalPoseLockEnabled();
    var btn = $("mat_eval_lock_pose_btn");
    if (btn) btn.textContent = locked ? "Unlock templated meniscus position" : "Lock templated meniscus position";
    var pad = $("mat_eval_pose_pad");
    if (pad) {
      pad.classList.toggle("mat-pose-locked", locked);
      pad.querySelectorAll("button").forEach(function (b) { b.disabled = locked; });
    }
    var note = $("mat_eval_pose_lock_note");
    if (note) note.textContent = locked ? "Meniscus position locked" : "Manual pose adjustments enabled";
  }

  /* ---------- fixation technique / anchor (mirrors app callbacks) ---------- */

  function setBtnVariant(btn, primary) {
    if (!btn) return;
    btn.classList.toggle("app-btn-primary", primary);
    btn.classList.toggle("app-btn-secondary", !primary);
  }
  function postFixTechnique() {
    // Full payload port of the app's pushFixTechniqueToViewer (app_gradio.py):
    // anterior_mode + anchor implant/socket drive the viewer's anchor-socket
    // rendering vs transtibial tunnel markers.
    postMessageToViewer("fix", "mat_v2_fix_technique_set", {
      technique: readHiddenValue("mat_fix_technique_state", "Soft tissue"),
      anterior_mode: readRadioValueFromWrap("mat_fix_anterior_mode", "Transtibial tunnel"),
      anchor_implant_type: readHiddenValue("mat_fix_anchor_implant_state", "Interference screw"),
      show_femur_bone: readCheckboxValueFromWrap("mat_fix_show_femur", true),
      show_tibia_bone: readCheckboxValueFromWrap("mat_fix_show_tibia", true),
      show_contralateral_meniscus: readCheckboxValueFromWrap("mat_fix_show_contralateral_meniscus", false),
      anchor_socket_depth_mm: readSliderValueFromWrap("mat_fix_anchor_socket_len", 22.0),
      anchor_socket_diameter_mm: readSliderValueFromWrap("mat_fix_anchor_socket_diam", 4.75),
      bridge_depth_mm: readSliderValueFromWrap("mat_fix_bridge_depth", 7.0),
      bridge_length_adjust_mm: readSliderValueFromWrap("mat_fix_bridge_length", 0.0),
      bridge_posterior_length_adjust_mm: readSliderValueFromWrap("mat_fix_bridge_length_post", 0.0),
      bridge_slot_angle_deg: readSliderValueFromWrap("mat_fix_bridge_angle", 0.0),
      bridge_si_shift_mm: readSliderValueFromWrap("mat_fix_bridge_si_shift", 0.0),
      client_ts: Date.now()
    });
  }
  function setTechnique(tech) {
    var st = $("mat_fix_technique_state");
    if (st) st.value = tech;
    var soft = tech === "Soft tissue";
    setBtnVariant($("mat_fix_soft_tissue_btn"), soft);
    setBtnVariant($("mat_fix_bone_bridge_btn"), !soft);
    var rg = $("fix-root-group"), bg = $("fix-bridge-group");
    if (rg) rg.classList.toggle("is-hidden", !soft);
    if (bg) bg.classList.toggle("is-hidden", soft);
    setFixMetricMode(tech, readRadioValueFromWrap("mat_fix_anterior_mode", "Transtibial tunnel"));
    postFixTechnique();
    var status = $("mat_fix_status");
    if (status) status.textContent = soft
      ? "Soft tissue / bone plug fixation — root options from saved session."
      : "Bone bridge technique — slot options active.";
  }
  function setAnchorImplant(name) {
    var st = $("mat_fix_anchor_implant_state");
    if (st) st.value = name;
    var isScrew = name === "Interference screw";
    setBtnVariant($("mat_fix_anchor_interference_btn"), isScrew);
    setBtnVariant($("mat_fix_anchor_allsuture_btn"), !isScrew);
    // socket defaults per implant (mirrors _anchor_implant_selection_updates reset_socket)
    var lenV = isScrew ? 22.0 : 20.0;
    var diaV = isScrew ? 4.75 : 2.6;
    setGSlider("mat_fix_anchor_socket_len", lenV);
    setGSlider("mat_fix_anchor_socket_diam", diaV);
    postFixTechnique();
  }
  function applyAnteriorModeUi() {
    var mode = readRadioValueFromWrap("mat_fix_anterior_mode", "Transtibial tunnel");
    var anchor = $("fix-anchor-group");
    if (anchor) anchor.classList.toggle("is-hidden", mode !== "Mini-open anchor");
    setFixMetricMode(readHiddenValue("mat_fix_technique_state", "Soft tissue"), mode);
  }

  /* ---------- gradio-style sliders (range + number pairs) ---------- */

  function setGSlider(wrapId, v) {
    var wrap = $(wrapId);
    if (!wrap) return;
    wrap.querySelectorAll("input").forEach(function (inp) { inp.value = String(v); });
  }
  function bindGSliders() {
    document.querySelectorAll(".g-slider").forEach(function (wrap) {
      var range = wrap.querySelector("input[type='range']");
      var num = wrap.querySelector("input[type='number']");
      if (!range || !num) return;
      range.addEventListener("input", function () { num.value = range.value; });
      num.addEventListener("input", function () { range.value = num.value; });
    });
    ["mat_fix_bridge_length", "mat_fix_bridge_length_post", "mat_fix_bridge_angle", "mat_fix_bridge_si_shift", "mat_fix_bridge_depth", "mat_fix_anchor_socket_len", "mat_fix_anchor_socket_diam"].forEach(function (id) {
      var wrap = $(id);
      if (wrap) wrap.addEventListener("input", function () { postFixTechnique(); }, true);
    });
  }

  /* ---------- compartment switching (viewer re-bootstrap from snapshot) ---------- */

  function switchViewerCompartment(comp) {
    ["frame-eval", "frame-fix"].forEach(function (id) {
      if (id === "frame-fix" && !fixLoaded) return;
      var fr = $(id);
      try {
        var doc = fr && fr.contentDocument;
        if (!doc) return;
        var sel = doc.getElementById("compartment");
        if (!sel) return;
        sel.value = comp;
        fr.contentWindow.__matDemoLoadOnce = true; // shim clicks "Load meshes" after bootstrap
        var b = doc.getElementById("btnBootstrap");
        if (b) b.click();
        var mode = id === "frame-fix" ? "fix" : "eval";
        setTimeout(function () {
          whenViewerSettled(mode, function () { pushInitialViewerState(mode); });
        }, 400);
      } catch (e) {}
    });
  }

  /* ---------- study banner + pipeline cards (page content around the app) ---------- */

  function fmt(v, dp) { return Number(v).toFixed(dp === undefined ? 1 : dp); }

  /* ---------- tabs ---------- */

  function activateTab(tab) {
    document.querySelectorAll(".app-tab").forEach(function (b) {
      var on = b.getAttribute("data-tab") === tab;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    ["eval", "mod", "fix"].forEach(function (t) {
      $("tabroot-" + t).classList.toggle("is-hidden", t !== tab);
    });
    $("workspace").setAttribute("data-active-tab", tab);

    if (tab === "mod" && !editorLoaded) {
      editorLoaded = true;
      var fr = $("editor-frame");
      $("loading-mod").classList.remove("is-hidden");
      fr.addEventListener("load", function () { $("loading-mod").classList.add("is-hidden"); }, { once: true });
      fr.src = fr.getAttribute("data-src");
    }
    if (tab === "fix" && !fixLoaded) {
      fixLoaded = true;
      var ff = $("frame-fix");
      $("loading-fix").classList.remove("is-hidden");
      ff.addEventListener("load", function () {
        $("loading-fix").classList.add("is-hidden");
      }, { once: true });
      ff.src = ff.getAttribute("data-src");
      whenViewerSettled("fix", function () {
        var comp = $("mat_eval_compartment").value;
        if (comp !== "medial") switchViewerCompartment(comp);
        pushInitialViewerState("fix");
      });
    }
  }

  /* ---------- boot ---------- */

  function wire() {
    function safe(fn) { try { fn(); } catch (e) { console.error('demo wiring block failed:', e); } }
    safe(function () {
      document.querySelectorAll(".app-tab").forEach(function (b) {
        b.addEventListener("click", function () { activateTab(b.getAttribute("data-tab")); });
      });
    });

    safe(function () {
      whenViewerSettled("eval", function () { pushInitialViewerState("eval"); });
    });

    safe(function () {
    bindTunnelEntryPadButtons("mat_eval_ant_entry_pad", "eval");
      bindTunnelEntryPadButtons("mat_eval_post_entry_pad", "eval");
      bindTunnelEntryPadButtons("mat_fix_ant_entry_pad", "fix");
      bindTunnelEntryPadButtons("mat_fix_post_entry_pad", "fix");
      bindEvalPosePadButtons();
      bindBoneVisibility("eval");
      bindBoneVisibility("fix");
      bindFixMetricBridge();
      bindGSliders();
    });

    safe(function () {
      $("mat_eval_lock_pose_btn").addEventListener("click", function () {
        var wrap = $("mat_eval_lock_pose_state");
        var cb = wrap && wrap.querySelector("input[type='checkbox']");
        if (!cb) return;
        cb.checked = !cb.checked;
        applyPoseLockUi();
        if (cb.checked) pushEvalPoseFromLeftSliders(true);
        var status = $("mat_eval_status");
        if (status) status.textContent = cb.checked
          ? "Templated meniscus position locked — Tab 3 kept in sync."
          : "Templated meniscus position unlocked — use the manual pose controls.";
      });
    });

    safe(function () {
      $("mat_eval_compartment").addEventListener("change", function () {
        switchViewerCompartment(this.value);
        var status = $("mat_eval_status");
        if (status) status.textContent = "Active compartment: " + this.value + " · viewer re-bootstrapped from snapshot.";
      });
    });

    safe(function () {
      $("mat_fix_soft_tissue_btn").addEventListener("click", function () { setTechnique("Soft tissue"); });
      $("mat_fix_bone_bridge_btn").addEventListener("click", function () { setTechnique("Bone bridge"); });
      $("mat_fix_anchor_interference_btn").addEventListener("click", function () { setAnchorImplant("Interference screw"); });
      $("mat_fix_anchor_allsuture_btn").addEventListener("click", function () { setAnchorImplant("All-suture anchor"); });
      safe(function () {
      document.querySelectorAll("#mat_fix_anterior_mode input[type='radio']").forEach(function (r) {
          r.addEventListener("change", function () { applyAnteriorModeUi(); postFixTechnique(); });
        });
      });
    });

    safe(function () {
      $("mat_fix_reset_drag_btn").addEventListener("click", function () {
        [["mat_eval_ant_entry_x", offsets0.ax], ["mat_eval_ant_entry_y", offsets0.ay], ["mat_eval_post_entry_x", offsets0.px], ["mat_eval_post_entry_y", offsets0.py],
         ["mat_fix_ant_entry_x", offsets0.ax], ["mat_fix_ant_entry_y", offsets0.ay], ["mat_fix_post_entry_x", offsets0.px], ["mat_fix_post_entry_y", offsets0.py]].forEach(function (kv) {
          var inp = findSliderInputByWrapId(kv[0]);
          if (inp) inp.value = String(kv[1]);
        });
        pushTunnelOffsetsFrom("fix", true);
        var status = $("mat_fix_status");
        if (status) status.textContent = "Start points reset to saved session values.";
      });
    });

    safe(function () {
      safe(function () {
      $("mat_fix_save_session_btn").addEventListener("click", function () {
          var snapshot = {};
          document.querySelectorAll("input").forEach(function (inp, i) {
            snapshot[inp.closest("[id]") ? inp.closest("[id]").id + ":" + i : "i" + i] =
              inp.type === "checkbox" ? inp.checked : inp.value;
          });
          try { localStorage.setItem("mat_demo_session", JSON.stringify({ saved_at: new Date().toISOString(), state: snapshot })); } catch (e) {}
          var status = $("mat_fix_status");
          if (status) status.textContent = "Session progress saved (web demo: stored in this browser).";
        });
      });
    });
  }

  function initFromStudy() {
    if (!S) return;
    var o = S.tunnel_entry_offsets_mm || {};
    offsets0 = {
      ax: o.anterior_x_mm || 0, ay: o.anterior_y_mm || 0,
      px: o.posterior_x_mm || 0, py: o.posterior_y_mm || 0
    };
    var lp = S.locked_eval_pose || {};
    [["mat_eval_ap_shift", lp.ap_shift_mm], ["mat_eval_ml_shift", lp.ml_shift_mm], ["mat_eval_si_shift", lp.si_shift_mm],
     ["mat_eval_rot_x", lp.rotation_x_deg], ["mat_eval_rot_y", lp.rotation_y_deg], ["mat_eval_rot_z", lp.rotation_z_deg]].forEach(function (kv) {
      if (kv[1] !== undefined && kv[1] !== null) {
        var inp = findSliderInputByWrapId(kv[0]);
        if (inp) inp.value = String(kv[1]);
      }
    });
    var st = S.fixation_session_state || {};
    if (st.anterior_mode) {
      var r = document.querySelector("#mat_fix_anterior_mode input[value=\"" + st.anterior_mode + "\"]");
      if (r) r.checked = true;
    }
    if (st.anchor_implant) {
      setAnchorImplant(st.anchor_implant);
      if (st.anchor_length_mm) setGSlider("mat_fix_anchor_socket_len", st.anchor_length_mm);
      if (st.anchor_diameter_mm) setGSlider("mat_fix_anchor_socket_diam", st.anchor_diameter_mm);
    }
    applyAnteriorModeUi();
    applyPoseLockUi();
    setFixMetricMode(readHiddenValue("mat_fix_technique_state", "Soft tissue"), readRadioValueFromWrap("mat_fix_anterior_mode", "Transtibial tunnel"));
  }

  window.__matDemo = {
    status: function () {
      return {
        locked: isEvalPoseLockEnabled(),
        pose: {
          ap: readSliderValueFromWrap("mat_eval_ap_shift", 0), ml: readSliderValueFromWrap("mat_eval_ml_shift", 0),
          si: readSliderValueFromWrap("mat_eval_si_shift", 0), rz: readSliderValueFromWrap("mat_eval_rot_z", 0)
        },
        offsets: tunnelOffsetPayloadFromPrefix("eval"),
        technique: readHiddenValue("mat_fix_technique_state", ""),
        fixLoaded: fixLoaded, editorLoaded: editorLoaded
      };
    }
  };

  fetch("demo/study.json")
    .then(function (r) { return r.json(); })
    .then(function (data) { S = data; wire(); initFromStudy(); })
    .catch(function () { wire(); applyPoseLockUi(); });
})();
