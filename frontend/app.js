const API_BASE =
  window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost"
    ? "http://127.0.0.1:8000"
    : "https://elevate-coaching-api.onrender.com";

const STORAGE_KEY = "elevate_erp_session_v2";

let session = loadSession();
let pendingPhone = "";
let cachedBatches = [];
window.cachedBatches = cachedBatches;
let currentAttendanceRows = [];
let currentMarksRows = [];
let currentParentData = null;
let deferredInstallPrompt = null;

function loadSession() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
  } catch {
    return null;
  }
}

function saveSession(data) {
  session = data;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function clearSession() {
  session = null;
  localStorage.removeItem(STORAGE_KEY);
}

function normalizePhoneInput(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function initials(name) {
  return (name || "ST")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
}

function escapeAttr(str) {
  return String(str ?? "").replace(/'/g, "\\'");
}

async function api(path, opts = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(opts.headers || {}),
    },
    ...opts,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `Request failed (${res.status})`);
  }
  return data;
}

function showScreen(screenId) {
  document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
  document.getElementById(screenId)?.classList.add("active");
}

function openModal(id) {
  document.getElementById(id)?.classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id)?.classList.add("hidden");
}

function setLoginError(msg = "") {
  const el = document.getElementById("login-error");
  if (!el) return;
  if (!msg) {
    el.textContent = "";
    el.classList.add("hidden");
  } else {
    el.textContent = msg;
    el.classList.remove("hidden");
  }
}

// ==================== AUTH ====================
async function requestOTP() {
  const rawPhone = document.getElementById("login-phone")?.value || "";
  const phone = normalizePhoneInput(rawPhone);
  setLoginError("");

  if (phone.length !== 10) {
    setLoginError("Enter a valid 10-digit mobile number.");
    return;
  }

  const btn = document.getElementById("btn-get-otp");
  try {
    if (btn) btn.disabled = true;
    const data = await api("/api/auth/request-otp", {
      method: "POST",
      body: JSON.stringify({ phone }),
    });

    pendingPhone = phone;
    document.getElementById("otp-section")?.classList.remove("hidden");

    const banner = document.getElementById("dev-otp-banner");
    if (banner && data.dev_otp) {
      banner.textContent = `Dev OTP (${data.detected_role}): ${data.dev_otp}`;
      banner.classList.remove("hidden");
    }

    const otpInput = document.getElementById("login-otp");
    if (otpInput && data.dev_otp) {
      otpInput.value = data.dev_otp;
    }
  } catch (err) {
    setLoginError(err.message || "Could not send OTP.");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function verifyOTP() {
  const otp = (document.getElementById("login-otp")?.value || "").trim();
  const phone = pendingPhone || normalizePhoneInput(document.getElementById("login-phone")?.value || "");
  setLoginError("");

  if (!phone || !otp) {
    setLoginError("Enter both mobile number and OTP.");
    return;
  }

  const btn = document.getElementById("btn-verify-otp");
  try {
    if (btn) btn.disabled = true;
    const data = await api("/api/auth/verify-otp", {
      method: "POST",
      body: JSON.stringify({ phone, otp }),
    });

    saveSession(data);
    await routeAuthenticatedSession();
  } catch (err) {
    setLoginError(err.message || "OTP verification failed.");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function routeAuthenticatedSession() {
  if (!session) {
    showScreen("login-screen");
    return;
  }

  if (session.role === "teacher") {
    showScreen("teacher-shell");
    initDefaultDates();
    await loadTeacherDashboard();
    openTeacherTab("home");
  } else if (session.role === "parent") {
    showScreen("parent-shell");
    setupParentChildrenSelector();
    await loadParentDashboard();
    openParentTab("home");
  } else {
    clearSession();
    showScreen("login-screen");
  }
}

function logout() {
  clearSession();
  pendingPhone = "";
  document.getElementById("otp-section")?.classList.add("hidden");
  document.getElementById("dev-otp-banner")?.classList.add("hidden");
  const otpInput = document.getElementById("login-otp");
  if (otpInput) otpInput.value = "";
  setLoginError("");
  showScreen("login-screen");
}

// ==================== TEACHER NAVIGATION ====================
function initDefaultDates() {
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, "0");
  const dd = String(today.getDate()).padStart(2, "0");

  const attDate = document.getElementById("att-date");
  if (attDate && !attDate.value) attDate.value = `${yyyy}-${mm}-${dd}`;

  const marksDate = document.getElementById("marks-date");
  if (marksDate && !marksDate.value) marksDate.value = `${yyyy}-${mm}-${dd}`;

  const feesMonth = document.getElementById("fees-month");
  if (feesMonth && !feesMonth.value) feesMonth.value = `${yyyy}-${mm}`;
}

function openTeacherTab(tabName) {
  document.querySelectorAll("#teacher-shell .tab-panel").forEach((panel) => {
    panel.classList.add("hidden");
    panel.classList.remove("active");
  });
  const target = document.getElementById(`t-tab-${tabName}`);
  if (target) {
    target.classList.remove("hidden");
    target.classList.add("active");
  }

  document.querySelectorAll("#teacher-shell .nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });

  if (tabName === "home") loadTeacherDashboard();
  if (tabName === "attendance") loadAttendance();
  if (tabName === "marks") loadMarks();
  if (tabName === "fees") loadFees();
  if (tabName === "account") renderAccountManagement();
}

function syncBatchSelects(batches, preferredId = null) {
  const currentAtt = preferredId || document.getElementById("att-batch-select")?.value;
  const currentMarks = preferredId || document.getElementById("marks-batch-select")?.value;
  const currentFees = preferredId || document.getElementById("fees-batch-select")?.value;

  const buildOptions = (selectedVal) =>
    batches
      .map(
        (b) =>
          `<option value="${b.id}" ${String(b.id) === String(selectedVal) ? "selected" : ""}>${escapeHtml(b.name)}</option>`
      )
      .join("");

  const attSel = document.getElementById("att-batch-select");
  const marksSel = document.getElementById("marks-batch-select");
  const feesSel = document.getElementById("fees-batch-select");

  if (attSel) attSel.innerHTML = buildOptions(currentAtt || batches[0]?.id || "");
  if (marksSel) marksSel.innerHTML = buildOptions(currentMarks || batches[0]?.id || "");
  if (feesSel) feesSel.innerHTML = buildOptions(currentFees || batches[0]?.id || "");
}

async function loadTeacherDashboard() {
  const teacherId = session?.user?.id;
  const query = teacherId ? `?teacher_id=${encodeURIComponent(teacherId)}` : "";
  const data = await api(`/api/teacher/dashboard${query}`);

  cachedBatches = data.batches || [];
  window.cachedBatches = cachedBatches;

  const displayName = session?.user?.name || data.teacher_name || "Elevate Teacher";
  document.getElementById("t-header-title").textContent = "Welcome Back";
  document.getElementById("t-header-sub").textContent = displayName;

  document.getElementById("t-summary-batches").textContent = `${data.batches_count} batches today`;
  document.getElementById("t-summary-absent").textContent =
    `${data.absent_today} parents were notified about absent students.`;

  document.getElementById("t-fee-collected").textContent =
    `₹${Number(data.fees_collected_month || 0).toLocaleString("en-IN")}`;
  document.getElementById("t-fee-pending-badge").textContent =
    `₹${Number(data.fees_pending_month || 0).toLocaleString("en-IN")} pending`;

  const listEl = document.getElementById("t-batches-list");
  if (listEl) {
    if (!cachedBatches.length) {
      listEl.innerHTML = `<div class="empty-state">No batches yet. Tap "+ New Batch" to create one.</div>`;
    } else {
      listEl.innerHTML = cachedBatches
        .map(
          (b) => `
          <div class="list-card clickable" onclick="openBatchInAttendance(${b.id})">
            <div>
              <strong>${escapeHtml(b.name)}</strong>
              <div class="muted">${b.student_count} students • ${escapeHtml(b.timing)}</div>
            </div>
            <span class="chev">→</span>
          </div>
        `
        )
        .join("");
    }
  }

  const accName = document.getElementById("acc-name");
  const accPhone = document.getElementById("acc-phone");
  const accUpi = document.getElementById("acc-upi");
  if (accName) accName.value = displayName;
  if (accPhone) accPhone.value = session?.user?.phone || data.teacher_phone || "";
  if (accUpi) accUpi.value = data.upi_id || "elevateclasses@okaxis";

  syncBatchSelects(cachedBatches);
}

function openBatchInAttendance(batchId) {
  const attSel = document.getElementById("att-batch-select");
  if (attSel) attSel.value = String(batchId);
  openTeacherTab("attendance");
}

// ==================== SEARCH ====================
let searchTimer = null;
function handleTeacherSearch() {
  clearTimeout(searchTimer);
  const q = (document.getElementById("t-search-input")?.value || "").trim();
  const box = document.getElementById("t-search-results");
  if (!box) return;

  if (!q) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }

  searchTimer = setTimeout(async () => {
    const ql = q.toLowerCase();
    const matchedBatches = cachedBatches.filter((b) => b.name.toLowerCase().includes(ql));
    const matchedStudents = await api(`/api/students?search=${encodeURIComponent(q)}`).catch(() => []);

    const batchHtml = matchedBatches.map(
      (b) => `<div class="search-item" onclick="openBatchInAttendance(${b.id})">
        <strong>${escapeHtml(b.name)}</strong> <small>Batch</small>
      </div>`
    );
    const studentHtml = matchedStudents.map(
      (s) => `<div class="search-item" onclick="openBatchInAttendance(${s.batch_id})">
        <strong>${escapeHtml(s.name)}</strong> <small>${escapeHtml(s.batch_name)} • ${s.attendance_pct}%</small>
      </div>`
    );

    const combined = [...batchHtml, ...studentHtml];
    box.innerHTML = combined.length ? combined.join("") : `<div class="search-item muted">No matches</div>`;
    box.classList.remove("hidden");
  }, 200);
}

// ==================== BATCHES & STUDENTS ====================
async function createBatch(event) {
  event.preventDefault();
  const payload = {
    name: document.getElementById("batch-name").value.trim(),
    timing: document.getElementById("batch-timing").value.trim(),
    monthly_fee: Number(document.getElementById("batch-fee").value || 1500),
    teacher_id: session?.user?.id || null,
  };

  try {
    const created = await api("/api/batches", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    document.getElementById("form-add-batch")?.reset();
    closeModal("modal-batch");
    await loadTeacherDashboard();
    syncBatchSelects(cachedBatches, created.id);
    if (!document.getElementById("t-tab-attendance")?.classList.contains("hidden")) {
      await loadAttendance();
    }
    alert(`Batch "${created.name}" created.`);
  } catch (err) {
    alert(err.message || "Could not create batch.");
  }
}

async function openAddStudentModal(preferredBatchId = null) {
  if (!cachedBatches.length) {
    await loadTeacherDashboard();
  }

  const batches = window.cachedBatches || cachedBatches || [];
  if (!batches.length) {
    alert("Create a batch first using + New Batch.");
    return;
  }

  const activeBatch =
    preferredBatchId ||
    document.getElementById("att-batch-select")?.value ||
    batches[0].id;

  const select = document.getElementById("student-batch-id");
  if (select) {
    select.innerHTML = batches
      .map(
        (b) =>
          `<option value="${b.id}" ${String(b.id) === String(activeBatch) ? "selected" : ""}>${escapeHtml(b.name)}</option>`
      )
      .join("");
  }

  openModal("modal-student");
}

async function submitAddStudent(event) {
  event.preventDefault();
  const batchId = Number(document.getElementById("student-batch-id")?.value);
  const rollRaw = (document.getElementById("student-roll-no")?.value || "").trim();
  const name = (document.getElementById("student-name")?.value || "").trim();
  const parentName = (document.getElementById("student-parent-name")?.value || "").trim();
  const parentPhone = normalizePhoneInput(document.getElementById("student-parent-phone")?.value || "");

  if (!batchId || !name || !parentName || parentPhone.length !== 10) {
    alert("Fill all required fields and enter a valid 10-digit parent WhatsApp number.");
    return;
  }

  try {
    await api("/api/students", {
      method: "POST",
      body: JSON.stringify({
        batch_id: batchId,
        roll_no: rollRaw ? Number(rollRaw) : null,
        name,
        parent_name: parentName,
        parent_whatsapp: parentPhone,
      }),
    });

    document.getElementById("form-add-student")?.reset();
    closeModal("modal-student");

    await loadTeacherDashboard();
    syncBatchSelects(cachedBatches, batchId);

    if (!document.getElementById("t-tab-attendance")?.classList.contains("hidden")) {
      await loadAttendance();
    }
    if (!document.getElementById("t-tab-marks")?.classList.contains("hidden")) {
      await loadMarks();
    }
    if (!document.getElementById("t-tab-fees")?.classList.contains("hidden")) {
      await loadFees();
    }
    alert(`Added ${name}.`);
  } catch (err) {
    alert(err.message || "Could not add student.");
  }
}

// ==================== ATTENDANCE ====================
async function loadAttendance() {
  if (!cachedBatches.length) {
    await loadTeacherDashboard();
  }
  const batchId = document.getElementById("att-batch-select")?.value;
  const attDate = document.getElementById("att-date")?.value;
  if (!batchId) {
    currentAttendanceRows = [];
    renderAttendance();
    return;
  }

  const qs = new URLSearchParams({ batch_id: batchId });
  if (attDate) qs.set("att_date", attDate);
  currentAttendanceRows = await api(`/api/attendance?${qs.toString()}`);
  renderAttendance();
}

function renderAttendance() {
  const total = currentAttendanceRows.length;
  const present = currentAttendanceRows.filter((r) => r.status === "PRESENT").length;
  const absent = total - present;

  document.getElementById("att-total").textContent = String(total);
  document.getElementById("att-present").textContent = String(present);
  document.getElementById("att-absent").textContent = String(absent);

  const listEl = document.getElementById("att-list");
  if (!listEl) return;

  if (!total) {
    listEl.innerHTML = `<div class="empty-state">No students in this batch yet. Tap "+ Add Student to Batch" above.</div>`;
    return;
  }

  listEl.innerHTML = currentAttendanceRows
    .map((row, idx) => {
      const isPresent = row.status === "PRESENT";
      return `
        <div class="list-card">
          <div class="student-meta">
            <span class="avatar">${initials(row.name)}</span>
            <div>
              <strong>${escapeHtml(row.name)}</strong>
              <div class="muted">Roll ${row.roll_no ?? idx + 1} • ${escapeHtml(row.parent_whatsapp || "")}</div>
            </div>
          </div>
          <div class="seg-toggle">
            <button class="seg-btn ${isPresent ? "active-present" : ""}" onclick="setAttStatus(${row.student_id}, 'PRESENT')">P</button>
            <button class="seg-btn ${!isPresent ? "active-absent" : ""}" onclick="setAttStatus(${row.student_id}, 'ABSENT')">A</button>
          </div>
        </div>
      `;
    })
    .join("");
}

function setAttStatus(studentId, status) {
  const row = currentAttendanceRows.find((r) => r.student_id === studentId);
  if (row) {
    row.status = status;
    renderAttendance();
  }
}

async function saveAttendance() {
  const batchId = Number(document.getElementById("att-batch-select")?.value);
  const attDate = document.getElementById("att-date")?.value;
  if (!batchId || !attDate || !currentAttendanceRows.length) return;

  try {
    const res = await api("/api/attendance/bulk", {
      method: "POST",
      body: JSON.stringify({
        batch_id: batchId,
        date: attDate,
        records: currentAttendanceRows.map((r) => ({
          student_id: r.student_id,
          status: r.status,
        })),
      }),
    });

    const absentNames = (res.absent_students || []).map((s) => s.name).join(", ");
    alert(
      absentNames
        ? `Saved ${res.saved} records. Absent: ${absentNames}`
        : `Saved ${res.saved} records. All present!`
    );
    await loadTeacherDashboard();
  } catch (err) {
    alert(err.message || "Could not save attendance.");
  }
}

// ==================== MARKS ====================
async function loadMarks() {
  const batchId = document.getElementById("marks-batch-select")?.value;
  const testName = (document.getElementById("marks-test-name")?.value || "Unit Test 1").trim();
  if (!batchId) {
    currentMarksRows = [];
    renderMarks();
    return;
  }

  const data = await api(
    `/api/marks?batch_id=${encodeURIComponent(batchId)}&test_name=${encodeURIComponent(testName)}`
  );
  currentMarksRows = data.students || [];
  const maxInput = document.getElementById("marks-max");
  if (maxInput && data.max_marks) maxInput.value = data.max_marks;
  renderMarks();
}

function renderMarks() {
  const listEl = document.getElementById("marks-list");
  if (!listEl) return;

  if (!currentMarksRows.length) {
    listEl.innerHTML = `<div class="empty-state">No students in this batch yet.</div>`;
    return;
  }

  listEl.innerHTML = currentMarksRows
    .map(
      (row, idx) => `
      <div class="list-card">
        <div>
          <strong>${escapeHtml(row.name)}</strong>
          <div class="muted">Roll ${row.roll_no ?? idx + 1}</div>
        </div>
        <input
          type="number"
          class="marks-input"
          data-student-id="${row.student_id}"
          min="0"
          value="${row.marks_obtained ?? ""}"
          placeholder="Marks"
        />
      </div>
    `
    )
    .join("");
}

async function saveMarks() {
  const batchId = Number(document.getElementById("marks-batch-select")?.value);
  const testName = (document.getElementById("marks-test-name")?.value || "Unit Test 1").trim();
  const maxMarks = Number(document.getElementById("marks-max")?.value || 50);
  const testDate = document.getElementById("marks-date")?.value || null;
  if (!batchId) return;

  const records = [];
  document.querySelectorAll(".marks-input").forEach((inp) => {
    if (inp.value !== "") {
      records.push({
        student_id: Number(inp.dataset.studentId),
        marks_obtained: Number(inp.value),
      });
    }
  });

  if (!records.length) {
    alert("Enter marks for at least one student.");
    return;
  }

  try {
    const res = await api("/api/marks/bulk", {
      method: "POST",
      body: JSON.stringify({
        batch_id: batchId,
        test_name: testName,
        max_marks: maxMarks,
        test_date: testDate,
        records,
      }),
    });

    alert(`Saved marks for ${res.saved} students.`);
  } catch (err) {
    alert(err.message || "Could not save marks.");
  }
}

// ==================== FEES ====================
async function loadFees() {
  const batchId = document.getElementById("fees-batch-select")?.value;
  const month = document.getElementById("fees-month")?.value;
  if (!batchId || !month) return;

  const data = await api(
    `/api/fees?batch_id=${encodeURIComponent(batchId)}&month=${encodeURIComponent(month)}`
  );

  document.getElementById("fees-collected-val").textContent =
    `₹${Number(data.collected || 0).toLocaleString("en-IN")}`;
  document.getElementById("fees-pending-val").textContent =
    `₹${Number(data.pending || 0).toLocaleString("en-IN")}`;

  const listEl = document.getElementById("fees-list");
  if (!listEl) return;

  const rows = data.students || [];
  if (!rows.length) {
    listEl.innerHTML = `<div class="empty-state">No students in this batch yet.</div>`;
    return;
  }

  listEl.innerHTML = rows
    .map((row) => {
      const isPaid = row.status === "PAID";
      return `
        <div class="list-card">
          <div>
            <strong>${escapeHtml(row.name)}</strong>
            <div class="muted">₹${Number(row.amount).toLocaleString("en-IN")} • Due ${escapeHtml(row.due_date)}</div>
          </div>
          ${
            isPaid
              ? `<span class="badge-green">PAID</span>`
              : `<button class="btn-primary-sm" onclick="markFeePaid(${row.student_id}, '${month}', ${row.amount})">Mark Paid</button>`
          }
        </div>
      `;
    })
    .join("");
}

async function markFeePaid(studentId, month, amount) {
  await api("/api/fees/pay", {
    method: "POST",
    body: JSON.stringify({
      student_id: studentId,
      month,
      amount,
      payment_mode: "UPI",
    }),
  });
  await loadFees();
  await loadTeacherDashboard();
}

// ==================== ACCOUNT & MANAGEMENT ====================
async function saveAccount() {
  const name = (document.getElementById("acc-name")?.value || "").trim();
  const phone = normalizePhoneInput(document.getElementById("acc-phone")?.value || "");
  const upiId = (document.getElementById("acc-upi")?.value || "").trim();

  await api("/api/account", {
    method: "PUT",
    body: JSON.stringify({
      teacher_id: session?.user?.id || null,
      name,
      phone,
      upi_id: upiId,
    }),
  });

  if (session?.user) {
    session.user.name = name;
    session.user.phone = phone;
    saveSession(session);
  }
  alert("Account settings updated.");
  await loadTeacherDashboard();
}

async function renderAccountManagement() {
  const batchListEl = document.getElementById("manage-batches-list");
  const studentBatchSel = document.getElementById("manage-student-batch");
  const studentListEl = document.getElementById("manage-students-list");
  if (!batchListEl || !studentBatchSel || !studentListEl) return;

  const teacherId = session?.user?.id;
  const query = teacherId ? `?teacher_id=${encodeURIComponent(teacherId)}` : "";
  const dash = await api(`/api/teacher/dashboard${query}`);
  const batches = dash.batches || [];
  cachedBatches = batches;
  window.cachedBatches = batches;

  if (!batches.length) {
    batchListEl.innerHTML = `<div class="empty-state">No batches yet.</div>`;
  } else {
    batchListEl.innerHTML = batches
      .map(
        (b) => `
        <div class="list-row">
          <div>
            <strong>${escapeHtml(b.name)}</strong>
            <div class="muted">${escapeHtml(b.timing)} • ₹${b.monthly_fee}/mo • ${b.student_count} students</div>
          </div>
          <div class="row-actions">
            <button class="btn-secondary" onclick='editBatchPrompt(${JSON.stringify(b)})'>Edit</button>
            <button class="btn-danger" onclick="deleteBatchAction(${b.id}, '${escapeAttr(b.name)}')">Delete</button>
          </div>
        </div>`
      )
      .join("");
  }

  const prevVal = studentBatchSel.value;
  studentBatchSel.innerHTML = batches
    .map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`)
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
  const students = await api(`/api/students?batch_id=${encodeURIComponent(batchId)}`);
  if (!students.length) {
    el.innerHTML = `<div class="empty-state">No students in this batch.</div>`;
    return;
  }
  el.innerHTML = students
    .map(
      (s) => `
      <div class="list-row">
        <div>
          <strong>${escapeHtml(s.name)}</strong>
          <div class="muted">Roll ${s.roll_no ?? "-"} • ${escapeHtml(s.parent_whatsapp || "")}</div>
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

  await api(`/api/batches/${b.id}`, {
    method: "PUT",
    body: JSON.stringify({ name, timing, monthly_fee }),
  });
  await loadTeacherDashboard();
  await renderAccountManagement();
}

async function deleteBatchAction(batchId, name) {
  if (!confirm(`Delete "${name}" and ALL its students, attendance, marks, and fees?`)) return;
  await api(`/api/batches/${batchId}`, { method: "DELETE" });
  await loadTeacherDashboard();
  await renderAccountManagement();
}

async function editStudentPrompt(s) {
  const name = prompt("Student name:", s.name);
  if (!name) return;
  const rollStr = prompt("Roll number:", s.roll_no ?? "");
  const roll_no = rollStr ? parseInt(rollStr, 10) : null;
  const parent_name = prompt("Parent name:", s.parent_name) ?? s.parent_name;
  const rawPhone = prompt("Parent WhatsApp (10 digits):", s.parent_whatsapp) ?? s.parent_whatsapp;
  const parent_whatsapp = normalizePhoneInput(rawPhone);

  await api(`/api/students/${s.id}`, {
    method: "PUT",
    body: JSON.stringify({
      batch_id: s.batch_id,
      roll_no,
      name,
      parent_name,
      parent_whatsapp,
    }),
  });
  await renderAccountManagement();
}

async function deleteStudentAction(studentId, name) {
  if (!confirm(`Delete "${name}" and all their attendance, marks, and fee records?`)) return;
  await api(`/api/students/${studentId}`, { method: "DELETE" });
  await loadTeacherDashboard();
  await renderAccountManagement();
}

// ==================== PARENT SHELL ====================
function setupParentChildrenSelector() {
  const sel = document.getElementById("p-child-select");
  const children = session?.children || [];
  if (!sel || !children.length) return;

  if (children.length > 1) {
    sel.innerHTML = children
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
      .join("");
    sel.classList.remove("hidden");
  } else {
    sel.classList.add("hidden");
  }
}

function openParentTab(tabName) {
  document.querySelectorAll("#parent-shell .tab-panel").forEach((panel) => {
    panel.classList.add("hidden");
    panel.classList.remove("active");
  });
  const target = document.getElementById(`p-tab-${tabName}`);
  if (target) {
    target.classList.remove("hidden");
    target.classList.add("active");
  }

  document.querySelectorAll("#parent-shell .nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
}

async function loadParentDashboard() {
  const children = session?.children || [];
  const sel = document.getElementById("p-child-select");
  const studentId = sel && !sel.classList.contains("hidden") ? sel.value : children[0]?.id;
  if (!studentId) return;

  const data = await api(`/api/parent/dashboard/${encodeURIComponent(studentId)}`);
  currentParentData = data;

  document.getElementById("p-student-name").textContent = data.student.name;
  document.getElementById("p-student-meta").textContent =
    `${data.student.batch_name || "Batch"} • Roll ${data.student.roll_no ?? "-"}`;

  const banner = document.getElementById("p-alert-banner");
  if (banner) {
    if (data.last_absent_date) {
      banner.textContent = `Absent on ${data.last_absent_date}`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
  }

  document.getElementById("p-att-pct").textContent = `${data.attendance_pct}% Attendance`;
  document.getElementById("p-fee-amount").textContent =
    `₹${Number(data.current_fee.amount).toLocaleString("en-IN")}`;
  document.getElementById("p-fee-due").textContent = `Due by ${data.current_fee.due_date}`;

  const badge = document.getElementById("p-fee-status-badge");
  if (badge) {
    badge.textContent = data.current_fee.status;
    badge.className = data.current_fee.status === "PAID" ? "badge-green" : "badge-amber";
  }

  const marksHtml = (data.latest_marks || []).length
    ? data.latest_marks
        .map(
          (m) => `<div class="list-row">
          <span>${escapeHtml(m.test_name)} (${escapeHtml(m.date)})</span>
          <strong>${m.marks_obtained}/${m.max_marks}</strong>
        </div>`
        )
        .join("")
    : `<div class="muted">No test scores yet.</div>`;

  document.getElementById("p-home-marks").innerHTML = marksHtml;
  document.getElementById("p-marks-list").innerHTML = marksHtml;

  const attHtml = (data.attendance_history || []).length
    ? data.attendance_history
        .map(
          (a) => `<div class="list-row">
          <span>${escapeHtml(a.date)}</span>
          <strong class="${a.status === "ABSENT" ? "text-red" : "text-green"}">${a.status}</strong>
        </div>`
        )
        .join("")
    : `<div class="muted">No attendance records this month.</div>`;
  document.getElementById("p-att-list").innerHTML = attHtml;

  const feeHistHtml = (data.fee_history || []).length
    ? data.fee_history
        .map(
          (f) => `<div class="list-row">
          <span>${escapeHtml(f.month)} • ₹${Number(f.amount).toLocaleString("en-IN")}</span>
          <strong>${f.status}</strong>
        </div>`
        )
        .join("")
    : `<div class="muted">No fee history yet.</div>`;
  document.getElementById("p-fee-history").innerHTML = feeHistHtml;

  const upiId = data.upi_id || "elevateclasses@okaxis";
  document.getElementById("p-upi-display").textContent = `UPI ID: ${upiId}`;
  const upiLink = document.getElementById("p-upi-link");
  if (upiLink) {
    const params = new URLSearchParams({
      pa: upiId,
      pn: data.institute_name || "Elevate Coaching Classes",
      am: String(data.current_fee.amount || 1500),
      cu: "INR",
    });
    upiLink.href = `upi://pay?${params.toString()}`;
  }
}

function copyUpiId() {
  const upiId = currentParentData?.upi_id || "elevateclasses@okaxis";
  navigator.clipboard?.writeText(upiId).then(() => alert(`Copied ${upiId}`));
}

// ==================== PWA ====================
function isIosSafari() {
  const ua = navigator.userAgent || "";
  const isIos = /iPad|iPhone|iPod/.test(ua) && !window.MSStream;
  const isStandalone = window.navigator.standalone === true;
  return isIos && !isStandalone;
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById("install-banner")?.classList.remove("hidden");
});

async function installPWA() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice.catch(() => null);
    deferredInstallPrompt = null;
    document.getElementById("install-banner")?.classList.add("hidden");
    return;
  }
  if (isIosSafari()) {
    alert("On iPhone: tap Share (square with arrow) → Add to Home Screen.");
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// ==================== BOOT ====================
window.addEventListener("DOMContentLoaded", () => {
  if (isIosSafari()) {
    document.getElementById("install-banner")?.classList.remove("hidden");
  }
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  routeAuthenticatedSession().catch(() => showScreen("login-screen"));
});