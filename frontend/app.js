// ==================== CONFIG & STATE ====================
const API_BASE =
  window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
    ? "http://127.0.0.1:8000"
    : "https://elevate-coaching-api.onrender.com";

const SESSION_KEY = "elevate_erp_session";

const state = {
  role: null,
  user: null,
  children: [],
  activeChildId: null,
  batches: [],
  activeBatchId: null,
  attMap: {},
};

// ==================== HELPERS ====================
function $(id) {
  return document.getElementById(id);
}

function todayISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off * 60000);
  return local.toISOString().slice(0, 10);
}

function currentMonthISO() {
  return todayISO().slice(0, 7);
}

function showToast(msg, isErr = false) {
  if (typeof window.toast === "function") {
    window.toast(msg, isErr);
    return;
  }
  let wrap = document.querySelector(".toast-wrap");
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.className = "toast-wrap";
    document.body.appendChild(wrap);
  }
  const el = document.createElement("div");
  el.className = `toast${isErr ? " err" : ""}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 260);
  }, 3000);
}

async function apiFetch(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const errMsg = data?.detail || `Request failed (${res.status})`;
    showToast(errMsg, true);
    throw new Error(errMsg);
  }
  return data;
}

function saveSession() {
  localStorage.setItem(
    SESSION_KEY,
    JSON.stringify({
      role: state.role,
      user: state.user,
      children: state.children,
      activeChildId: state.activeChildId,
    })
  );
}

function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed?.role) return false;
    state.role = parsed.role;
    state.user = parsed.user || null;
    state.children = parsed.children || [];
    state.activeChildId = parsed.activeChildId || (state.children[0]?.id ?? null);
    return true;
  } catch {
    return false;
  }
}

function setScreen(screenId) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  const target = $(screenId);
  if (target) target.classList.add("active");
}

function escapeAttr(str) {
  return String(str ?? "").replace(/'/g, "\\'");
}

// ==================== AUTH ====================
async function requestOTP() {
  const phone = ($("login-phone")?.value || "").trim();
  const errEl = $("login-error");
  const otpSec = $("otp-section");
  const devBanner = $("dev-otp-banner");
  if (errEl) errEl.classList.add("hidden");

  try {
    const data = await apiFetch("/api/auth/request-otp", {
      method: "POST",
      body: JSON.stringify({ phone }),
    });
    if (otpSec) otpSec.classList.remove("hidden");
    if (devBanner) {
      if (data.dev_otp) {
        devBanner.textContent = `Dev OTP (${data.detected_role}): ${data.dev_otp}`;
        devBanner.classList.remove("hidden");
      } else {
        devBanner.classList.add("hidden");
      }
    }
    $("login-otp")?.focus();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }
  }
}

async function verifyOTP() {
  const phone = ($("login-phone")?.value || "").trim();
  const otp = ($("login-otp")?.value || "").trim();
  const errEl = $("login-error");
  if (errEl) errEl.classList.add("hidden");

  try {
    const data = await apiFetch("/api/auth/verify-otp", {
      method: "POST",
      body: JSON.stringify({ phone, otp }),
    });
    state.role = data.role;
    if (data.role === "teacher") {
      state.user = data.user;
      state.children = [];
      state.activeChildId = null;
      saveSession();
      await openTeacherPortal();
    } else {
      state.user = { phone: data.phone };
      state.children = data.children || [];
      state.activeChildId = state.children[0]?.id || null;
      saveSession();
      await openParentPortal();
    }
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }
  }
}

function logout() {
  localStorage.removeItem(SESSION_KEY);
  state.role = null;
  state.user = null;
  state.children = [];
  state.activeChildId = null;
  state.activeBatchId = null;
  if ($("login-otp")) $("login-otp").value = "";
  if ($("otp-section")) $("otp-section").classList.add("hidden");
  if ($("dev-otp-banner")) $("dev-otp-banner").classList.add("hidden");
  setScreen("login-screen");
}

// ==================== TEACHER PORTAL ====================
async function openTeacherPortal() {
  setScreen("teacher-shell");
  if ($("att-date") && !$("att-date").value) $("att-date").value = todayISO();
  if ($("fees-month") && !$("fees-month").value) $("fees-month").value = currentMonthISO();
  await refreshDashboard();
  switchTeacherTab("home");
}

function switchTeacherTab(tab) {
  document.querySelectorAll("#teacher-shell .tab-panel").forEach((p) => {
    p.classList.add("hidden");
    p.classList.remove("active");
  });
  const panel = $(`t-tab-${tab}`);
  if (panel) {
    panel.classList.remove("hidden");
    panel.classList.add("active");
  }

  document.querySelectorAll("#teacher-shell .nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tab);
  });

  if (tab === "attendance") loadAttendance();
  if (tab === "marks") loadMarks();
  if (tab === "fees") loadFees();
  if (tab === "account") renderAccountManagement();
}

async function refreshDashboard() {
  const teacherId = state.user?.id || 1;
  const dash = await apiFetch(`/api/teacher/dashboard?teacher_id=${teacherId}`);
  state.batches = dash.batches || [];
  if (!state.activeBatchId && state.batches.length) {
    state.activeBatchId = state.batches[0].id;
  } else if (
    state.activeBatchId &&
    !state.batches.some((b) => String(b.id) === String(state.activeBatchId))
  ) {
    state.activeBatchId = state.batches[0]?.id || null;
  }

  if ($("t-header-name")) $("t-header-name").textContent = dash.teacher_name || "Teacher";
  if ($("stat-batches")) $("stat-batches").textContent = dash.batches_count ?? 0;
  if ($("stat-absent")) $("stat-absent").textContent = dash.absent_today ?? 0;
  if ($("stat-collected")) $("stat-collected").textContent = `₹${dash.fees_collected_month ?? 0}`;
  if ($("stat-pending")) $("stat-pending").textContent = `₹${dash.fees_pending_month ?? 0}`;

  if ($("acc-name")) $("acc-name").value = dash.teacher_name || "";
  if ($("acc-phone")) $("acc-phone").value = dash.teacher_phone || "";
  if ($("acc-upi")) $("acc-upi").value = dash.upi_id || "";

  populateBatchSelectors();
  renderHomeBatches();
}

function populateBatchSelectors() {
  const opts = state.batches
    .map((b) => `<option value="${b.id}">${b.name}</option>`)
    .join("");
  ["att-batch", "marks-batch", "fees-batch"].forEach((id) => {
    const sel = $(id);
    if (!sel) return;
    sel.innerHTML = opts;
    if (state.activeBatchId) sel.value = state.activeBatchId;
  });
}

function renderHomeBatches() {
  const list = $("home-batches-list");
  if (!list) return;
  if (!state.batches.length) {
    list.innerHTML = `<div class="empty-state">No batches yet. Tap "+ New Batch" to get started.</div>`;
    return;
  }
  list.innerHTML = state.batches
    .map(
      (b) => `
    <div class="list-card clickable" onclick="selectBatchAndOpenAttendance(${b.id})">
      <div>
        <strong>${b.name}</strong>
        <div class="muted">${b.timing} • ₹${b.monthly_fee}/mo • ${b.student_count} students</div>
      </div>
      <span class="chev">›</span>
    </div>`
    )
    .join("");
}

function selectBatchAndOpenAttendance(batchId) {
  state.activeBatchId = batchId;
  populateBatchSelectors();
  switchTeacherTab("attendance");
}

// ==================== ACCOUNT SETTINGS ====================
async function saveAccount() {
  const name = ($("acc-name")?.value || "").trim();
  const phone = ($("acc-phone")?.value || "").trim();
  const upi_id = ($("acc-upi")?.value || "").trim();

  const updated = await apiFetch("/api/account", {
    method: "PUT",
    body: JSON.stringify({
      teacher_id: state.user?.id || 1,
      name,
      phone,
      upi_id,
    }),
  });
  state.user = { ...state.user, ...updated };
  saveSession();
  showToast("Account settings saved");
  await refreshDashboard();
}

// ==================== ATTENDANCE ====================
async function loadAttendance() {
  const batchId = $("att-batch")?.value || state.activeBatchId;
  const attDate = $("att-date")?.value || todayISO();
  const listEl = $("att-list");
  if (!listEl) return;

  if (!batchId) {
    listEl.innerHTML = `<div class="empty-state">Create a batch first.</div>`;
    updateAttStats();
    return;
  }
  state.activeBatchId = Number(batchId);
  const rows = await apiFetch(`/api/attendance?batch_id=${batchId}&att_date=${attDate}`);
  state.attMap = {};
  rows.forEach((r) => {
    state.attMap[r.student_id] = r.status || "PRESENT";
  });

  if (!rows.length) {
    listEl.innerHTML = `<div class="empty-state">No students in this batch yet.</div>`;
    updateAttStats();
    return;
  }

  listEl.innerHTML = rows
    .map((r) => {
      const initials = (r.name || "S")
        .split(" ")
        .map((p) => p[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();
      const isP = r.status !== "ABSENT";
      return `
      <div class="list-card" id="att-row-${r.student_id}">
        <div class="student-meta">
          <div class="avatar">${initials}</div>
          <div>
            <strong>${r.name}</strong>
            <div class="muted">Roll ${r.roll_no ?? "-"} • ${r.parent_whatsapp}</div>
          </div>
        </div>
        <div class="seg-toggle">
          <button class="seg-btn ${isP ? "active-present" : ""}" onclick="setAttStatus(${r.student_id}, 'PRESENT')">P</button>
          <button class="seg-btn ${!isP ? "active-absent" : ""}" onclick="setAttStatus(${r.student_id}, 'ABSENT')">A</button>
        </div>
      </div>`;
    })
    .join("");
  updateAttStats();
}

function setAttStatus(studentId, status) {
  state.attMap[studentId] = status;
  const row = $(`att-row-${studentId}`);
  if (row) {
    const btns = row.querySelectorAll(".seg-btn");
    btns[0]?.classList.toggle("active-present", status === "PRESENT");
    btns[1]?.classList.toggle("active-absent", status === "ABSENT");
  }
  updateAttStats();
}

function updateAttStats() {
  const vals = Object.values(state.attMap);
  const present = vals.filter((v) => v === "PRESENT").length;
  const absent = vals.filter((v) => v === "ABSENT").length;
  if ($("att-total")) $("att-total").textContent = vals.length;
  if ($("att-present")) $("att-present").textContent = present;
  if ($("att-absent")) $("att-absent").textContent = absent;
}

async function saveAttendance() {
  const batchId = Number($("att-batch")?.value || state.activeBatchId);
  const attDate = $("att-date")?.value || todayISO();
  if (!batchId) return;

  const records = Object.entries(state.attMap).map(([student_id, status]) => ({
    student_id: Number(student_id),
    status,
  }));
  const res = await apiFetch("/api/attendance/bulk", {
    method: "POST",
    body: JSON.stringify({ batch_id: batchId, date: attDate, records }),
  });
  showToast(`Attendance saved (${res.saved} students)`);
  await refreshDashboard();
}

// ==================== MARKS ====================
async function loadMarks() {
  const batchId = $("marks-batch")?.value || state.activeBatchId;
  const testName = ($("marks-test-name")?.value || "Unit Test 1").trim();
  const listEl = $("marks-list");
  if (!listEl || !batchId) return;

  const data = await apiFetch(
    `/api/marks?batch_id=${batchId}&test_name=${encodeURIComponent(testName)}`
  );
  if ($("marks-max")) $("marks-max").value = data.max_marks || 50;

  if (!data.students?.length) {
    listEl.innerHTML = `<div class="empty-state">No students in this batch yet.</div>`;
    return;
  }

  listEl.innerHTML = data.students
    .map(
      (s) => `
    <div class="list-card">
      <div>
        <strong>${s.name}</strong>
        <div class="muted">Roll ${s.roll_no ?? "-"}</div>
      </div>
      <input
        type="number"
        class="marks-input"
        data-student-id="${s.student_id}"
        value="${s.marks_obtained ?? ""}"
        placeholder="--"
        min="0"
      />
    </div>`
    )
    .join("");
}

async function saveMarks() {
  const batchId = Number($("marks-batch")?.value || state.activeBatchId);
  const testName = ($("marks-test-name")?.value || "Unit Test 1").trim();
  const maxMarks = parseInt($("marks-max")?.value || "50", 10) || 50;
  if (!batchId) return;

  const records = [];
  document.querySelectorAll("#marks-list .marks-input").forEach((inp) => {
    if (inp.value !== "") {
      records.push({
        student_id: Number(inp.dataset.studentId),
        marks_obtained: parseInt(inp.value, 10) || 0,
      });
    }
  });
  const res = await apiFetch("/api/marks/bulk", {
    method: "POST",
    body: JSON.stringify({
      batch_id: batchId,
      test_name: testName,
      max_marks: maxMarks,
      records,
    }),
  });
  showToast(`Marks saved (${res.saved} students)`);
}

// ==================== FEES ====================
async function loadFees() {
  const batchId = $("fees-batch")?.value || state.activeBatchId;
  const month = $("fees-month")?.value || currentMonthISO();
  const listEl = $("fees-list");
  if (!listEl || !batchId) return;

  const data = await apiFetch(`/api/fees?batch_id=${batchId}&month=${month}`);
  if ($("fees-collected")) $("fees-collected").textContent = `₹${data.collected || 0}`;
  if ($("fees-pending")) $("fees-pending").textContent = `₹${data.pending || 0}`;

  if (!data.students?.length) {
    listEl.innerHTML = `<div class="empty-state">No students in this batch yet.</div>`;
    return;
  }

  listEl.innerHTML = data.students
    .map(
      (s) => `
    <div class="list-card">
      <div>
        <strong>${s.name}</strong>
        <div class="muted">₹${s.amount} • Due ${s.due_date}</div>
      </div>
      ${
        s.status === "PAID"
          ? `<span class="badge-green">PAID</span>`
          : `<button class="btn-primary-sm" onclick="markFeePaid(${s.student_id}, '${month}', ${s.amount})">Mark Paid</button>`
      }
    </div>`
    )
    .join("");
}

async function markFeePaid(studentId, month, amount) {
  await apiFetch("/api/fees/pay", {
    method: "POST",
    body: JSON.stringify({ student_id: studentId, month, amount, payment_mode: "UPI" }),
  });
  showToast("Fee marked as PAID");
  await loadFees();
  await refreshDashboard();
}

// ==================== PARENT PORTAL ====================
async function openParentPortal() {
  setScreen("parent-shell");
  const sel = $("parent-child-select");
  if (sel) {
    sel.innerHTML = state.children
      .map((c) => `<option value="${c.id}">${c.name} (${c.batch_name})</option>`)
      .join("");
    if (state.activeChildId) sel.value = state.activeChildId;
    sel.onchange = () => {
      state.activeChildId = Number(sel.value);
      saveSession();
      loadParentDashboard();
    };
  }
  await loadParentDashboard();
}

async function loadParentDashboard() {
  if (!state.activeChildId) return;
  const d = await apiFetch(`/api/parent/dashboard/${state.activeChildId}`);
  if ($("p-student-name")) $("p-student-name").textContent = d.student.name;
  if ($("p-student-batch")) $("p-student-batch").textContent = d.student.batch_name;
  if ($("p-att-pct")) $("p-att-pct").textContent = `${d.attendance_pct}%`;
  if ($("p-fee-amount")) $("p-fee-amount").textContent = `₹${d.current_fee.amount}`;
  if ($("p-fee-status")) {
    $("p-fee-status").textContent = d.current_fee.status;
    $("p-fee-status").className =
      d.current_fee.status === "PAID" ? "badge-green" : "badge-amber";
  }

  const marksEl = $("p-marks-list");
  if (marksEl) {
    marksEl.innerHTML = d.latest_marks.length
      ? d.latest_marks
          .map(
            (m) => `
          <div class="list-row">
            <div><strong>${m.test_name}</strong><div class="muted">${m.date}</div></div>
            <strong>${m.marks_obtained}/${m.max_marks}</strong>
          </div>`
          )
          .join("")
      : `<div class="empty-state">No test marks yet.</div>`;
  }
}

// ==================== ACCOUNT MANAGEMENT (BATCHES & STUDENTS) ====================
async function renderAccountManagement() {
  const batchListEl = document.getElementById("manage-batches-list");
  const studentBatchSel = document.getElementById("manage-student-batch");
  const studentListEl = document.getElementById("manage-students-list");
  if (!batchListEl || !studentBatchSel || !studentListEl) return;

  const dash = await apiFetch(`/api/teacher/dashboard?teacher_id=${state.user?.id || 1}`);
  const batches = dash.batches || [];

  // 1. Batches list
  if (!batches.length) {
    batchListEl.innerHTML = `<div class="empty-state">No batches yet.</div>`;
  } else {
    batchListEl.innerHTML = batches
      .map(
        (b) => `
      <div class="list-row">
        <div>
          <strong>${b.name}</strong>
          <div class="muted">${b.timing} • ₹${b.monthly_fee}/mo • ${b.student_count} students</div>
        </div>
        <div class="row-actions">
          <button class="btn-secondary" onclick='editBatchPrompt(${JSON.stringify(b)})'>Edit</button>
          <button class="btn-danger" onclick="deleteBatchAction(${b.id}, '${escapeAttr(b.name)}')">Delete</button>
        </div>
      </div>`
      )
      .join("");
  }

  // 2. Batch dropdown for Students
  const prevVal = studentBatchSel.value;
  studentBatchSel.innerHTML = batches
    .map((b) => `<option value="${b.id}">${b.name}</option>`)
    .join("");
  if (prevVal && batches.some((b) => String(b.id) === prevVal)) {
    studentBatchSel.value = prevVal;
  }

  studentBatchSel.onchange = () => loadManageStudents(studentBatchSel.value);
  if (batches.length) {
    await loadManageStudents(studentBatchSel.value);
  } else {
    studentListEl.innerHTML = `<div class="empty-state">Add a batch first to manage students.</div>`;
  }
}

async function loadManageStudents(batchId) {
  const el = document.getElementById("manage-students-list");
  if (!el || !batchId) return;
  const students = await apiFetch(`/api/students?batch_id=${batchId}`);
  if (!students.length) {
    el.innerHTML = `<div class="empty-state">No students in this batch.</div>`;
    return;
  }
  el.innerHTML = students
    .map(
      (s) => `
    <div class="list-row">
      <div>
        <strong>${s.name}</strong>
        <div class="muted">Roll ${s.roll_no ?? "-"} • ${s.parent_whatsapp}</div>
      </div>
      <div class="row-actions">
        <button class="btn-secondary" onclick='editStudentPrompt(${JSON.stringify(s)})'>Edit</button>
        <button class="btn-danger" onclick="deleteStudentAction(${s.id}, '${escapeAttr(s.name)}')">Delete</button>
      </div>
    </div>`
    )
    .join("");
}

async function editBatchPrompt(b) {
  const name = prompt("Batch name:", b.name);
  if (!name) return;
  const timing = prompt("Timing:", b.timing) ?? b.timing;
  const feeStr = prompt("Monthly fee (₹):", b.monthly_fee);
  const monthly_fee = parseInt(feeStr, 10) || b.monthly_fee;

  await apiFetch(`/api/batches/${b.id}`, {
    method: "PUT",
    body: JSON.stringify({ name, timing, monthly_fee }),
  });
  showToast("Batch updated");
  await refreshDashboard();
  await renderAccountManagement();
}

async function deleteBatchAction(batchId, name) {
  if (!confirm(`Delete "${name}" and ALL its students, attendance, marks, and fees?`)) return;
  await apiFetch(`/api/batches/${batchId}`, { method: "DELETE" });
  showToast("Batch deleted");
  await refreshDashboard();
  await renderAccountManagement();
}

async function editStudentPrompt(s) {
  const name = prompt("Student name:", s.name);
  if (!name) return;
  const rollStr = prompt("Roll number:", s.roll_no ?? "");
  const roll_no = rollStr ? parseInt(rollStr, 10) : null;
  const parent_name = prompt("Parent name:", s.parent_name) ?? s.parent_name;
  const parent_whatsapp =
    prompt("Parent WhatsApp (10 digits):", s.parent_whatsapp) ?? s.parent_whatsapp;

  await apiFetch(`/api/students/${s.id}`, {
    method: "PUT",
    body: JSON.stringify({
      batch_id: s.batch_id,
      roll_no,
      name,
      parent_name,
      parent_whatsapp,
    }),
  });
  showToast("Student updated");
  await renderAccountManagement();
}

async function deleteStudentAction(studentId, name) {
  if (!confirm(`Delete "${name}" and all their attendance, marks, and fee records?`)) return;
  await apiFetch(`/api/students/${studentId}`, { method: "DELETE" });
  showToast("Student deleted");
  await refreshDashboard();
  await renderAccountManagement();
}

// ==================== INIT ====================
document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll("#teacher-shell .nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTeacherTab(btn.dataset.tab));
  });

  if (loadSession()) {
    if (state.role === "teacher") {
      openTeacherPortal();
    } else if (state.role === "parent") {
      openParentPortal();
    }
  } else {
    setScreen("login-screen");
  }
});