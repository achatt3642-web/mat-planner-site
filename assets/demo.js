/* MAT Planner research demo. One unposed graft per compartment. The parent
   owns accepted shape, pose, openings, technique and cortical starts. */
(function () {
  "use strict";

  const modes = ["eval","mod","fix"];
  const sides = ["medial","lateral"];
  const $ = id => document.getElementById(id);
  const status = text => { $("plan-status").textContent = text; };
  const frame = mode => $(mode === "mod" ? "editor-frame" : "frame-" + mode);
  const cases = new Map((window.MAT_GRAFTS || []).map(c => [c.compartment, c]));
  if (location.origin === "null" || !sides.every(side=>cases.has(side))) {
    status(location.origin === "null" ? "Use the local launcher or open mat-planner.org/demo.html." : "Graft data unavailable. Reload this page.");
    return;
  }
  const run = cases.get("medial").id.replace(/_medial$/, "");
  const model = cases.get("medial").model.toUpperCase();
  const version = run + "/" + model + "/9";
  const storageKey = "mat-plan/" + version;
  const ready = {}, timers = {}, revision = {};
  let side = "medial", records, pendingSave = null;

  function postMessageToViewer(mode, type, payload) {
    if (!ready[mode]) return false;
    frame(mode).contentWindow.postMessage({type,payload}, location.origin);
    return true;
  }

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

  function readPose() {
    return {
      ap_shift_mm: readSliderValueFromWrap("mat_eval_ap_shift", 0),
      ml_shift_mm: readSliderValueFromWrap("mat_eval_ml_shift", 0),
      si_shift_mm: readSliderValueFromWrap("mat_eval_si_shift", 0),
      rotation_x_deg: readSliderValueFromWrap("mat_eval_rot_x", 0),
      rotation_y_deg: readSliderValueFromWrap("mat_eval_rot_y", 0),
      rotation_z_deg: readSliderValueFromWrap("mat_eval_rot_z", 0),
      rotation_about_si_deg: readSliderValueFromWrap("mat_eval_rot_z", 0),
      client_ts: Date.now()
    };
  }
  function sendPlan(mode) {
    if (!ready[mode]) return;
    revision[mode] = (revision[mode] || 0) + 1;
    postMessageToViewer(mode,"mat_v2_plan_set",{
      revision:revision[mode], compartment:side, edit:records[side].edit, pose:readPose()
    });
  }
  function readouts() {
    const f = v=>(v>0?"+":"") + Number(v).toFixed(1);
    const pose = readPose();
    const shifts = [pose.ml_shift_mm,pose.ap_shift_mm,pose.si_shift_mm].map(f);
    const angles = [pose.rotation_x_deg,pose.rotation_y_deg,pose.rotation_z_deg].map(f);
    $("pose-values").textContent = "ML / AP / SI (mm)  "+shifts.join(" / ")+"\nX / Y / Z (°)  "+angles.join(" / ");
    const o = tunnelOffsetPayloadFromPrefix("eval");
    for (const mode of ["eval","fix"]) {
      $("mat_"+mode+"_ant_readout").textContent = f(o.anterior_x_mm)+" / "+f(o.anterior_y_mm);
      $("mat_"+mode+"_post_readout").textContent = f(o.posterior_x_mm)+" / "+f(o.posterior_y_mm);
    }
  }
  function pushEvalPoseFromLeftSliders() {
    readouts();
    sendPlan("eval");
    if (isEvalPoseLockEnabled()) sendPlan("fix");
  }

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
    readouts();
    postMessageToViewer("eval", "mat_v2_tunnel_offsets_set", local);
    postMessageToViewer("fix", "mat_v2_tunnel_offsets_set", local);
  }

  function pushBoneVisibilityToViewer(mode) {
    const prefix = "mat_" + mode + "_show_";
    postMessageToViewer(mode,"mat_v2_eval_bone_visibility_set",{
      show_femur_bone:readCheckboxValueFromWrap(prefix+"femur"),
      show_tibia_bone:readCheckboxValueFromWrap(prefix+"tibia"),
      show_cartilage:readCheckboxValueFromWrap(prefix+"cartilage"),
      show_contralateral_meniscus:readCheckboxValueFromWrap(prefix+"contralateral_meniscus")
    });
  }

  function fmtMetric(v, unit) {
    var n = Number(v);
    if (v == null || !isFinite(n)) return "--";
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
    $("handle-angle").textContent = (p.handle_edited ? "Edited" : "Demo preset")+" · "+fmtMetric(p.handle_angle_deg,"°")+" from SI";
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
      pushEvalPoseFromLeftSliders();
    }, true);
  }

  /* ---------- pose lock (mirrors app label/behavior) ---------- */

  function applyPoseLockUi() {
    var locked = isEvalPoseLockEnabled();
    var btn = $("mat_eval_lock_pose_btn");
    if (btn) btn.textContent = locked ? "Unlock position" : "Lock position";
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
      ant_tunnel_diameter_mm: 6, post_tunnel_diameter_mm: 6,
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
      ? "Soft tissue or bone plugs · 6 mm tunnel preview."
      : "Bone bridge · adjust the slot in the right panel.";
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
    document.querySelectorAll(".g-slider").forEach(wrap=>{
      const range = wrap.querySelector("input[type=range]");
      const num = wrap.querySelector("input[type=number]");
      range.oninput = () => { num.value = range.value; postFixTechnique(); };
      // Wait for complete decimal input. Normalize to the step on commit.
      num.oninput = () => {
        if (num.value && num.validity.valid) {
          range.value = num.value;
          postFixTechnique();
        }
      };
      num.onchange = num.onblur = () => {
        if (num.value && Number.isFinite(num.valueAsNumber)) range.value = num.value;
        num.value = range.value;
        postFixTechnique();
      };
    });
  }

  // Radio keys include the option name. The paired number fields are projections
  // of their range controls, never a second source of geometry.
  const inputs = new Map(Array.from(document.querySelectorAll("#workspace input:not([type=number])"), el=>[
    el.type === "radio" ? el.name + "/" + el.value : el.closest("[id]").id, el
  ]));
  const toggle = el=>el.type === "checkbox" || el.type === "radio";
  function capture() {
    return Object.fromEntries(Array.from(inputs, ([name,el]) => [name,toggle(el) ? el.checked : el.value]));
  }
  const defaults = capture();
  function freshRecords() {
    return Object.fromEntries(sides.map(s=>[s,{controls:{...defaults},edit:null,starts:null}]));
  }
  function restoreControls() {
    $("mat_eval_compartment").value = side;
    const rec = records[side];
    for (const [name,el] of inputs) {
      if (toggle(el)) el.checked = rec.controls[name];
      else if (el.type === "range") setGSlider(name,rec.controls[name]);
      else el.value = rec.controls[name];
    }
    mirrorTunnelOffsetsToPrefix("fix",tunnelOffsetPayloadFromPrefix("eval"));
    readouts();
    const screw = $("mat_fix_anchor_implant_state").value === "Interference screw";
    setBtnVariant($("mat_fix_anchor_interference_btn"),screw);
    setBtnVariant($("mat_fix_anchor_allsuture_btn"),!screw);
    setTechnique($("mat_fix_technique_state").value);
    applyAnteriorModeUi();
    applyPoseLockUi();
    const other = side === "medial" ? "lateral" : "medial";
    for (const mode of ["eval","fix"]) {
      $("mat_"+mode+"_show_contralateral_meniscus").querySelector("span").textContent = "Show "+other+" meniscus";
    }
    updateLabel();
  }
  function updateLabel() {
    $("current-case").textContent = model+" · Left knee · "+(side==="medial"?"Medial":"Lateral")+
      (records[side].edit ? " · Edited" : "");
    $("mat_eval_status").textContent = records[side].edit ? "Locked graft edit · purple" : model+" prediction · orange";
  }
  function showLoading(mode,failed=false) {
    const host = $("loading-"+mode);
    host.classList.remove("is-hidden");
    host.replaceChildren(failed ? "Unable to load the 3D view. " : "Loading "+(mode==="mod"?"graft editor":side+" plan")+"…");
    if (failed) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "app-btn app-btn-secondary";
      retry.textContent = "Retry";
      retry.onclick = () => { dispose(mode); start(mode); };
      host.append(retry);
    }
  }
  function dispose(mode) {
    ready[mode] = false;
    clearTimeout(timers[mode]);
    const old = frame(mode);
    if (old.hasAttribute("src")) {
      const fresh = old.cloneNode(false);
      fresh.removeAttribute("src");
      old.replaceWith(fresh);
    }
    if (mode === "fix") {
      cancelSave();
      $("mat_fix_save_session_btn").disabled = true;
      document.querySelectorAll(".mat-fix-metric-row strong").forEach(el=>el.textContent="--");
    }
    if (mode === "eval") applyEvalEntryMetricPayload({});
  }
  function start(mode) {
    const el = frame(mode);
    if (el.hasAttribute("src")) return;
    showLoading(mode);
    const url = new URL(el.dataset.src, location.href);
    url.searchParams.set("compartment",side);
    url.searchParams.set("v","9");
    el.src = url;
    timers[mode] = setTimeout(()=>{ if (!ready[mode]) showLoading(mode,true); },45000);
  }
  function activateTab(tab) {
    if (tab==="fix" && !isEvalPoseLockEnabled()) {
      inputs.get("mat_eval_lock_pose_state").checked = true;
      applyPoseLockUi();
      pushEvalPoseFromLeftSliders();
      status("Position locked for fixation.");
    }
    for (const mode of modes) {
      const active = mode===tab;
      const btn = $("tabbtn-"+mode);
      btn.classList.toggle("is-active",active);
      btn.setAttribute("aria-selected",String(active));
      $("tabroot-"+mode).classList.toggle("is-hidden",!active);
    }
    $("workspace").dataset.activeTab = tab;
    start(tab);
    postMessageToViewer(tab,"mat_refresh",{});
  }
  function switchSide(next) {
    if (!sides.includes(next) || side===next) return;
    records[side].controls = capture();
    dispose("eval"); dispose("fix");
    side = next;
    restoreControls();
    postMessageToViewer("mod","mat_tab2_set",{compartment:side});
    activateTab($("workspace").dataset.activeTab);
    status("Showing the "+side+" plan.");
  }
  function hydrated(mode) {
    clearTimeout(timers[mode]);
    ready[mode] = true;
    $("loading-"+mode).classList.add("is-hidden");
    if (mode==="mod") {
      for (const s of [...sides.filter(s=>s!==side),side]) {
        const edit = records[s].edit;
        postMessageToViewer("mod","mat_tab2_set",{compartment:s,sliders:edit?.sliders||null,locked:!!edit});
      }
      return;
    }
    sendPlan(mode);
    postMessageToViewer(mode,"mat_v2_tunnel_offsets_set",tunnelOffsetPayloadFromPrefix("eval"));
    pushBoneVisibilityToViewer(mode);
    if (mode==="fix") {
      postFixTechnique();
      const starts = records[side].starts;
      if (starts) postMessageToViewer(mode,"mat_v2_fix_start_overrides_set",starts);
    }
  }

  const vec = v=>Array.isArray(v) && v.length===3 && v.every(x=>Number.isFinite(x) && Math.abs(x)<1000);
  const points = (v,n)=>Array.isArray(v) && v.length===n && v.every(vec);
  function validEdit(edit,c) {
    return points(edit?.vertices,c.mesh_vertices.length) && points(edit.centerline,c.centerline_world.length) &&
      edit.centerline[0][1]>edit.centerline.at(-1)[1] && edit.sliders && Object.values(edit.sliders).every(Number.isFinite);
  }
  function validStarts(p,s) {
    return p && p.run_id===run && p.compartment===s && p.mode==="fix" &&
      vec(p.anterior_start_xyz_mm) && vec(p.posterior_start_xyz_mm) && (p.anchor_handle_dir==null||vec(p.anchor_handle_dir));
  }
  function acceptEditor(p) {
    const c = cases.get(side);
    const ack = {nonce:p.nonce,compartment:p.compartment,ok:false};
    try {
      if (!p.nonce || p.compartment!==side || p.run_id!==run) throw Error("Study changed. Retry in the active compartment.");
      let next = null;
      if (p.action==="lock") {
        const d = p.data;
        next = {vertices:d.mesh_vertices_world_mm,centerline:d.centerline_world_mm,sliders:p.sliders};
        if (!validEdit(next,c) || JSON.stringify(d.mesh_faces)!==JSON.stringify(c.mesh_faces) ||
            JSON.stringify(d.original_centerline_world_mm)!==JSON.stringify(c.centerline_world) ||
            JSON.stringify(d.original_mesh_vertices_world_mm)!==JSON.stringify(c.mesh_vertices))
          throw Error("Graft and planning study do not match.");
      } else if (p.action!=="revert") throw Error("Unknown action.");
      records[side].edit = next;
      updateLabel();
      pushEvalPoseFromLeftSliders();
      status(next ? "Graft edit locked." : "Original graft restored.");
      ack.ok = true;
    } catch (err) { ack.message = err.message; }
    postMessageToViewer("mod","mat_tab2_scaffold_ack",ack);
  }
  function onMessage(ev) {
    if (ev.origin!==location.origin || !ev.source || !ev.data) return;
    const mode = modes.find(m=>frame(m).contentWindow===ev.source);
    if (!mode) return;
    const {type,payload:p={}} = ev.data;
    if (mode==="mod") {
      if (type==="mat_tab2_ready" && p.run_id===run) hydrated(mode);
      if (type==="mat_tab2_compartment" && p.run_id===run) switchSide(p.compartment);
      if (type==="mat_tab2_scaffold_action") acceptEditor(p);
      return;
    }
    if (p.compartment && p.compartment!==side) return;
    if (type==="mat_v2_ready") return hydrated(mode);
    if (type==="mat_v2_error") {
      clearTimeout(timers[mode]);
      ready[mode] = false;
      $("mat_fix_save_session_btn").disabled = true;
      return showLoading(mode,true);
    }
    if (!ready[mode]) return;
    if (mode==="eval" && type==="mat_v2_opening_metrics") applyEvalEntryMetricPayload(p);
    if (mode!=="fix") return;
    if (type==="mat_v2_plan_applied" && p.revision===revision.fix) $("mat_fix_save_session_btn").disabled = false;
    if (type==="mat_v2_fix_metrics") applyFixMetricPayload(p);
    if (type==="mat_v2_fix_start_overrides" && validStarts(p,side)) records[side].starts = p;
    if (type==="mat_v2_starts_snapshot" && pendingSave && pendingSave.nonce===p.nonce) {
      cancelSave();
      if (p.busy || !validStarts(p.starts,side)) return status("Finish placing the starts and save again.");
      records[side].starts = p.starts;
      records[side].controls = capture();
      try {
        localStorage.setItem(storageKey,JSON.stringify({version,side,records}));
        status("Saved both plans in this browser.");
      } catch (_) { status("Save failed. Check browser storage."); }
    }
  }
  function cancelSave() {
    clearTimeout(pendingSave?.timer);
    pendingSave = null;
  }
  function save() {
    if (!ready.fix) return status("Wait for fixation to finish loading.");
    cancelSave();
    const nonce = String(performance.now());
    pendingSave = {nonce,timer:setTimeout(()=>{cancelSave();status("Save failed. Retry after loading.");},4000)};
    postMessageToViewer("fix","mat_v2_fix_start_overrides_request",{nonce});
  }
  function validate(rec,s) {
    if (!rec || (rec.edit && !validEdit(rec.edit,cases.get(s))) ||
        (rec.starts && !validStarts(rec.starts,s))) return false;
    for (const [key,el] of inputs) {
      const value = rec.controls[key];
      if (toggle(el)) { if (typeof value!=="boolean") return false; }
      else if (el.type==="range") {
        const copy = el.cloneNode();
        copy.value = value;
        if (copy.value!==value) return false;
      }
    }
    return ["Soft tissue","Bone bridge"].includes(rec.controls.mat_fix_technique_state) &&
      ["Interference screw","All-suture anchor"].includes(rec.controls.mat_fix_anchor_implant_state) &&
      rec.controls["ant-root/Mini-open anchor"]!==rec.controls["ant-root/Transtibial tunnel"];
  }
  function reset(saved) {
    modes.forEach(dispose);
    side = saved?.side || "medial";
    records = saved?.records || freshRecords();
    restoreControls();
    activateTab(saved ? "fix" : "eval");
  }
  function restore() {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return status("No saved plan in this browser.");
      const data = JSON.parse(raw);
      if (data.version!==version || !sides.includes(data.side) || !sides.every(s=>validate(data.records[s],s)))
        throw Error("Incompatible plan");
      reset(data);
      status("Restored both saved plans.");
    } catch (_) { status("Could not restore this plan. Check browser storage."); }
  }
  function focusDemo() {
    const on = document.body.classList.toggle("presentation");
    $("focus-demo").textContent = on ? "Exit focus" : "Focus mode";
    $("focus-demo").setAttribute("aria-pressed",String(on));
    window.scrollTo(0,0);
  }
  window.addEventListener("message",onMessage);
  window.addEventListener("keydown",ev=>{
    if (ev.key==="Escape" && document.body.classList.contains("presentation")) focusDemo();
  });
  document.querySelectorAll(".app-tab").forEach(b=>b.onclick=()=>activateTab(b.dataset.tab));
  for (const mode of ["eval","fix"]) {
    for (const point of ["ant","post"]) bindTunnelEntryPadButtons("mat_"+mode+"_"+point+"_entry_pad",mode);
    for (const layer of ["femur","tibia","cartilage","contralateral_meniscus"])
      $("mat_"+mode+"_show_"+layer).onchange = ()=>pushBoneVisibilityToViewer(mode);
  }
  bindEvalPosePadButtons();
  bindGSliders();
  $("mat_eval_lock_pose_btn").onclick = ()=>{
    const cb = inputs.get("mat_eval_lock_pose_state");
    cb.checked = !cb.checked;
    applyPoseLockUi();
    if (cb.checked) pushEvalPoseFromLeftSliders();
    status(cb.checked ? "Position locked." : "Adjust position, then lock or open fixation.");
  };
  $("mat_eval_compartment").onchange = ev=>switchSide(ev.target.value);
  $("mat_fix_soft_tissue_btn").onclick = ()=>setTechnique("Soft tissue");
  $("mat_fix_bone_bridge_btn").onclick = ()=>setTechnique("Bone bridge");
  $("mat_fix_anchor_interference_btn").onclick = ()=>setAnchorImplant("Interference screw");
  $("mat_fix_anchor_allsuture_btn").onclick = ()=>setAnchorImplant("All-suture anchor");
  $("mat_fix_anterior_mode").onchange = ()=>{ applyAnteriorModeUi(); postFixTechnique(); };
  $("mat_fix_reset_drag_btn").onclick = ()=>{
    records[side].starts = null;
    postMessageToViewer("fix","mat_v2_reset_starts",{});
    status("Cortical starts and anchor direction reset. Openings unchanged.");
  };
  $("mat_fix_save_session_btn").onclick = save;
  $("restore-plan").onclick = restore;
  $("reset-demo").onclick = ()=>{reset();status("Demo reset. Saved plans kept.");};
  $("focus-demo").onclick = focusDemo;
  reset();
})();
