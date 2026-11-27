const API_URL = "https://elevate-coaching-api.onrender.com";

let absentStudentIds = new Set();
let currentTestStudents = [];
let currentFeesData = [];
let allBatches = [];
let activeWaQueue = [];
let waQueueTimer = null;

window.onload = () => {
  const now = new Date();
  document.getElementById("fee-month").value = `${now.getFullYear()}-${String(
    now.getMonth() + 1
  ).padStart(2, "0")}`;
  document.getElementById("live-date-label").innerText = now.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
  });

  if (sessionStorage.getItem("cp_auth") === "1") {
    unlockApp();
  }
};

function getMsgLang() {
  return document.getElementById("msg-lang-select")?.value || "en";
}

function onLanguageChange() {
  if (document.getElementById("tab-fees").classList.contains("active")) {
    loadFees();
  }
}

async function loginWithPin() {
  const pin = document.getElementById("login-pin").value.trim();
  const errorEl = document.getElementById("login-error");
  errorEl.innerText = "";

  const res = await fetch(`${API_URL}/auth/verify-pin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin }),
  });

  if (!res.ok) {
    errorEl.innerText = "Invalid Faculty PIN. Try again.";
    return;
  }

  const data = await res.json();
  sessionStorage.setItem("cp_auth", "1");
  document.getElementById("header-institute-name").innerText = data.institute_name;
  unlockApp();
}

function unlockApp() {
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("main-app").classList.remove("hidden");
  loadSettings();
  loadBatches();
  refreshKpis();
}

async function refreshKpis() {
  const month = document.getElementById("fee-month").value;
  const [batchesRes, feesRes] = await Promise.all([
    fetch(`${API_URL}/batches`),
    fetch(`${API_URL}/fees?month=${month}&lang=${getMsgLang()}`),
  ]);
  const batches = await batchesRes.json();
  const fees = await feesRes.json();

  const pendingCount = fees.filter((f) => f.status === "PENDING").length;
  document.getElementById("kpi-batches").innerText = batches.length;
  document.getElementById("kpi-students").innerText = fees.length;
  document.getElementById("kpi-pending-fees").innerText = pendingCount;
}

function switchTab(tabName, btn) {
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
  document.getElementById(`tab-${tabName}`).classList.add("active");
  btn.classList.add("active");

  refreshKpis();
  if (tabName === "fees") loadFees();
  if (tabName === "attendance" || tabName === "tests" || tabName === "setup") loadBatches();
}

// --- SETTINGS ---
async function loadSettings() {
  const res = await fetch(`${API_URL}/settings`);
  const s = await res.json();
  document.getElementById("header-institute-name").innerText = s.institute_name;
  document.getElementById("set-institute-name").value = s.institute_name;
  document.getElementById("set-upi-id").value = s.upi_id;
  document.getElementById("set-pin").value = s.pin;
}

async function saveSettings() {
  const institute_name = document.getElementById("set-institute-name").value.trim();
  const upi_id = document.getElementById("set-upi-id").value.trim();
  const pin = document.getElementById("set-pin").value.trim();

  if (!institute_name || !upi_id || !pin) {
    alert("Complete all institute settings fields.");
    return;
  }

  await fetch(`${API_URL}/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ institute_name, upi_id, pin }),
  });

  document.getElementById("header-institute-name").innerText = institute_name;
  alert("Institute profile updated.");
}

// --- BATCHES & STUDENTS (CREATE, EDIT, DELETE, BULK IMPORT) ---
async function loadBatches() {
  const res = await fetch(`${API_URL}/batches`);
  allBatches = await res.json();

  ["att-batch-select", "test-batch-select", "student-batch-select"].forEach((id) => {
    const sel = document.getElementById(id);
    const prevVal = sel.value;
    sel.innerHTML = `<option value="">-- Choose Batch --</option>`;
    allBatches.forEach((b) => {
      sel.innerHTML += `<option value="${b.id}">${b.name} • ${b.timing} (₹${b.monthly_fee})</option>`;
    });
    if (prevVal) sel.value = prevVal;
  });

  renderBatchesManageList();
  loadManageStudents();
  refreshKpis();
}

function renderBatchesManageList() {
  const box = document.getElementById("batches-manage-list");
  if (!box) return;
  if (!allBatches.length) {
    box.innerHTML = `<p class="empty-msg">No batches created yet.</p>`;
    return;
  }

  box.innerHTML = allBatches
    .map(
      (b) => `
      <div class="manage-item">
        <div>
          <strong>${b.name}</strong><br/>
          <small style="color:#475569;">${b.timing} • ₹${b.monthly_fee}/mo</small>
        </div>
        <div class="manage-actions">
          <button type="button" class="btn-small btn-edit" onclick="editBatch(${b.id})">Edit</button>
          <button type="button" class="btn-small btn-danger" onclick="deleteBatch(${b.id})">Delete</button>
        </div>
      </div>
    `
    )
    .join("");
}

async function createBatch() {
  const name = document.getElementById("batch-name").value.trim();
  const timing = document.getElementById("batch-timing").value.trim();
  const monthly_fee = parseInt(document.getElementById("batch-fee").value);

  if (!name || !timing || !monthly_fee) return alert("Enter batch name, timing, and fee.");

  await fetch(`${API_URL}/batches`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, timing, monthly_fee }),
  });

  document.getElementById("batch-name").value = "";
  document.getElementById("batch-timing").value = "";
  document.getElementById("batch-fee").value = "";
  await loadBatches();
  alert("Batch created.");
}

async function editBatch(batchId) {
  const batch = allBatches.find((b) => b.id === batchId);
  if (!batch) return;

  const name = prompt("Batch Name:", batch.name);
  if (name === null || !name.trim()) return;
  const timing = prompt("Batch Timing:", batch.timing);
  if (timing === null || !timing.trim()) return;
  const feeStr = prompt("Monthly Fee (₹):", String(batch.monthly_fee));
  const monthly_fee = parseInt(feeStr);
  if (!monthly_fee) return;

  await fetch(`${API_URL}/batches/${batchId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: name.trim(), timing: timing.trim(), monthly_fee }),
  });

  await loadBatches();
  alert("Batch updated.");
}

async function deleteBatch(batchId) {
  if (!confirm("Delete this batch and its enrolled students/records?")) return;
  await fetch(`${API_URL}/batches/${batchId}`, { method: "DELETE" });
  await loadBatches();
  alert("Batch deleted.");
}

async function addStudent() {
  const batch_id = parseInt(document.getElementById("student-batch-select").value);
  const name = document.getElementById("student-name").value.trim();
  const parent_name = document.getElementById("parent-name").value.trim();
  const parent_whatsapp = document.getElementById("parent-whatsapp").value.trim();

  if (!batch_id || !name || !parent_name || !parent_whatsapp) {
    return alert("Complete all student enrollment fields.");
  }

  await fetch(`${API_URL}/students`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ batch_id, name, parent_name, parent_whatsapp }),
  });

  document.getElementById("student-name").value = "";
  document.getElementById("parent-name").value = "";
  document.getElementById("parent-whatsapp").value = "";
  await loadManageStudents();
  await refreshKpis();
  alert("Student enrolled.");
}

async function importBulkStudents() {
  const batch_id = parseInt(document.getElementById("student-batch-select").value);
  const rawText = document.getElementById("bulk-students-input").value.trim();

  if (!batch_id) return alert("Choose a batch first.");
  if (!rawText) return alert("Paste at least one student line.");

  const students = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(",").map((p) => p.trim());
      return {
        name: parts[0] || "",
        parent_name: parts[1] || "Parent",
        parent_whatsapp: parts[2] || "",
      };
    })
    .filter((s) => s.name && s.parent_whatsapp);

  if (!students.length) {
    return alert("Format each line as: Student Name, Parent Name, 10-Digit Phone");
  }

  const res = await fetch(`${API_URL}/students/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ batch_id, students }),
  });
  const data = await res.json();

  document.getElementById("bulk-students-input").value = "";
  await loadManageStudents();
  await refreshKpis();
  alert(`${data.added_count} students imported.`);
}

async function loadManageStudents() {
  const batchId = document.getElementById("student-batch-select").value;
  const box = document.getElementById("students-manage-list");
  if (!box) return;

  if (!batchId) {
    box.innerHTML = `<p class="empty-msg">Select a batch above to view, edit, or remove students.</p>`;
    return;
  }

  const res = await fetch(`${API_URL}/batches/${batchId}/students`);
  const students = await res.json();

  if (!students.length) {
    box.innerHTML = `<p class="empty-msg">No students in this batch yet.</p>`;
    return;
  }

  box.innerHTML = students
    .map(
      (s) => `
      <div class="manage-item">
        <div>
          <strong>${s.name}</strong><br/>
          <small style="color:#475569;">${s.parent_name} • ${s.parent_whatsapp}</small>
        </div>
        <div class="manage-actions">
          <button type="button" class="btn-small btn-edit" onclick='editStudent(${JSON.stringify(
            s
          )})'>Edit</button>
          <button type="button" class="btn-small btn-danger" onclick="deleteStudent(${s.id})">Delete</button>
        </div>
      </div>
    `
    )
    .join("");
}

async function editStudent(student) {
  const name = prompt("Student Name:", student.name);
  if (name === null || !name.trim()) return;
  const parent_name = prompt("Parent Name:", student.parent_name);
  if (parent_name === null || !parent_name.trim()) return;
  const parent_whatsapp = prompt("Parent WhatsApp:", student.parent_whatsapp);
  if (parent_whatsapp === null || !parent_whatsapp.trim()) return;

  await fetch(`${API_URL}/students/${student.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: name.trim(),
      parent_name: parent_name.trim(),
      parent_whatsapp: parent_whatsapp.trim(),
      batch_id: student.batch_id,
    }),
  });

  await loadManageStudents();
  alert("Student updated.");
}

async function deleteStudent(studentId) {
  if (!confirm("Remove this student from the batch?")) return;
  await fetch(`${API_URL}/students/${studentId}`, { method: "DELETE" });
  await loadManageStudents();
  await refreshKpis();
  alert("Student removed.");
}

// --- WHATSAPP SEND-ALL QUEUE ---
function sendAllWhatsAppQueue(links, statusElId) {
  if (!links || !links.length) return;

  if (waQueueTimer) {
    clearInterval(waQueueTimer);
    waQueueTimer = null;
  }

  activeWaQueue = links.map((item) => ({
    label: item.label,
    url: item.url,
    opened: false,
  }));

  const statusEl = document.getElementById(statusElId);

  const first = activeWaQueue[0];
  first.opened = true;
  const firstWin = window.open(first.url, "_blank", "noopener,noreferrer");
  if (!firstWin) {
    first.opened = false;
  }

  if (activeWaQueue.length === 1) {
    if (statusEl) {
      statusEl.classList.remove("hidden");
      statusEl.innerText = `Opened 1 of 1 WhatsApp chat (${first.label}).`;
    }
    return;
  }

  let index = 1;
  if (statusEl) {
    statusEl.classList.remove("hidden");
    statusEl.innerText = `Opened 1 of ${activeWaQueue.length} — next in 1.2s...`;
  }

  waQueueTimer = setInterval(() => {
    if (index >= activeWaQueue.length) {
      clearInterval(waQueueTimer);
      waQueueTimer = null;
      if (statusEl) {
        statusEl.innerText = `Queue complete (${activeWaQueue.length} chats processed).`;
      }
      return;
    }

    const current = activeWaQueue[index];
    const win = window.open(current.url, "_blank", "noopener,noreferrer");
    current.opened = Boolean(win);

    if (statusEl) {
      statusEl.innerText = `Triggered ${index + 1} of ${activeWaQueue.length}: ${current.label}`;
    }
    index++;
  }, 1200);
}

// --- ATTENDANCE ---
function updateAbsentCounter() {
  document.getElementById("att-counter-pill").innerText = `${absentStudentIds.size} Absent`;
}

async function loadBatchStudents() {
  const batchId = document.getElementById("att-batch-select").value;
  const listDiv = document.getElementById("student-att-list");
  const btn = document.getElementById("submit-att-btn");
  const metaBar = document.getElementById("batch-summary-bar");
  document.getElementById("absent-alerts-box").classList.add("hidden");
  absentStudentIds.clear();
  updateAbsentCounter();

  if (!batchId) {
    metaBar.classList.add("hidden");
    listDiv.innerHTML = `<p class="empty-msg">Select a batch above to begin roll call.</p>`;
    btn.classList.add("hidden");
    return;
  }

  const batchObj = allBatches.find((b) => String(b.id) === String(batchId));
  const res = await fetch(`${API_URL}/batches/${batchId}/students`);
  const students = await res.json();

  if (batchObj) {
    metaBar.innerText = `${batchObj.name} • ${batchObj.timing} • ${students.length} Students`;
    metaBar.classList.remove("hidden");
  }

  if (!students.length) {
    listDiv.innerHTML = `<p class="empty-msg">No students enrolled in this batch yet.</p>`;
    btn.classList.add("hidden");
    return;
  }

  listDiv.innerHTML = "";
  students.forEach((s, i) => {
    listDiv.innerHTML += `
      <div class="student-row" id="stu-row-${s.id}" onclick="toggleAbsent(${s.id})">
        <div>
          <strong>${i + 1}. ${s.name}</strong><br/>
          <small style="color:#475569;">Guardian: ${s.parent_name}</small>
        </div>
        <span class="badge present" id="stu-badge-${s.id}">PRESENT</span>
      </div>
    `;
  });
  btn.classList.remove("hidden");
}

function toggleAbsent(id) {
  const row = document.getElementById(`stu-row-${id}`);
  const badge = document.getElementById(`stu-badge-${id}`);
  if (absentStudentIds.has(id)) {
    absentStudentIds.delete(id);
    row.classList.remove("absent");
    badge.className = "badge present";
    badge.innerText = "PRESENT";
  } else {
    absentStudentIds.add(id);
    row.classList.add("absent");
    badge.className = "badge absent";
    badge.innerText = "ABSENT";
  }
  updateAbsentCounter();
}

async function submitAttendance() {
  const batch_id = parseInt(document.getElementById("att-batch-select").value);
  const res = await fetch(`${API_URL}/attendance?lang=${getMsgLang()}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ batch_id, absent_student_ids: Array.from(absentStudentIds) }),
  });
  const data = await res.json();

  const box = document.getElementById("absent-alerts-box");
  const list = document.getElementById("absent-alerts-list");
  list.innerHTML = "";

  if (data.absent_alerts.length) {
    const queueItems = data.absent_alerts.map((a) => ({
      label: `${a.student_name} (${a.parent_name})`,
      url: a.whatsapp_link,
    }));

    list.innerHTML += `
      <button type="button" class="btn-send-all" id="att-send-all-btn">
        Send All Absent Alerts (${queueItems.length})
      </button>
      <div id="att-queue-status" class="queue-status hidden"></div>
    `;

    data.absent_alerts.forEach((a) => {
      list.innerHTML += `<a href="${a.whatsapp_link}" target="_blank" class="btn-wa">Alert ${a.student_name} (${a.parent_name})</a>`;
    });

    box.classList.remove("hidden");
    document.getElementById("att-send-all-btn").onclick = () =>
      sendAllWhatsAppQueue(queueItems, "att-queue-status");
  } else {
    box.classList.add("hidden");
    alert("Roll call locked. 100% attendance recorded.");
  }
}

// --- FEES, RECEIPTS & CSV EXPORT ---
function downloadCsv(filename, rows) {
  const csvContent = rows
    .map((row) =>
      row
        .map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`)
        .join(",")
    )
    .join("\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function exportFeesCsv() {
  if (!currentFeesData.length) return alert("No fee records to export.");
  const month = document.getElementById("fee-month").value || "report";
  const rows = [
    ["Receipt No", "Student", "Guardian", "Batch", "Month", "Amount", "Status", "Paid Date", "Mode"],
    ...currentFeesData.map((f) => [
      f.receipt_no,
      f.student_name,
      f.parent_name,
      f.batch_name,
      f.month,
      f.amount,
      f.status,
      f.paid_date || "",
      f.payment_mode || "",
    ]),
  ];
  downloadCsv(`elevate-fees-${month}.csv`, rows);
}

async function loadFees() {
  const month = document.getElementById("fee-month").value;
  const res = await fetch(`${API_URL}/fees?month=${month}&lang=${getMsgLang()}`);
  currentFeesData = await res.json();

  const listDiv = document.getElementById("fees-list");
  let pending = 0;
  let collectedAmt = 0;
  let dueAmt = 0;

  if (!currentFeesData.length) {
    listDiv.innerHTML = `<p class="empty-msg">No student fee records for this cycle.</p>`;
    document.getElementById("fee-pending-count").innerText = "0 Pending";
    document.getElementById("fee-collected-amt").innerText = "₹0";
    document.getElementById("fee-due-amt").innerText = "₹0";
    return;
  }

  listDiv.innerHTML = "";
  currentFeesData.forEach((f, idx) => {
    if (f.status === "PENDING") {
      pending++;
      dueAmt += Number(f.amount) || 0;
    } else {
      collectedAmt += Number(f.amount) || 0;
    }

    listDiv.innerHTML += `
      <div class="card">
        <div class="row-between">
          <div>
            <strong>${f.student_name}</strong><br/>
            <small style="color:#475569;">${f.batch_name} • ₹${f.amount}</small>
          </div>
          <span class="badge ${f.status === "PAID" ? "paid" : "pending"}">${f.status}</span>
        </div>
        <div class="fee-actions">
          ${
            f.status === "PENDING"
              ? `<button class="btn-small" style="background:#1e3a8a;color:#fff" onclick="markPaid(${f.student_id})">Mark Paid</button>
                 <a href="${f.whatsapp_reminder_link}" target="_blank" class="btn-small" style="background:#16a34a;color:#fff">WhatsApp Reminder</a>`
              : `<button class="btn-small" style="background:#0f172a;color:#fff" onclick="openReceipt(${idx})">View Receipt</button>`
          }
        </div>
      </div>
    `;
  });

  document.getElementById("fee-pending-count").innerText = `${pending} Pending`;
  document.getElementById("fee-collected-amt").innerText = `₹${collectedAmt.toLocaleString("en-IN")}`;
  document.getElementById("fee-due-amt").innerText = `₹${dueAmt.toLocaleString("en-IN")}`;
  document.getElementById("kpi-pending-fees").innerText = pending;
}

async function markPaid(studentId) {
  const month = document.getElementById("fee-month").value;
  await fetch(`${API_URL}/fees/${studentId}/pay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ month, payment_mode: "UPI" }),
  });
  await loadFees();
  const idx = currentFeesData.findIndex((item) => item.student_id === studentId);
  if (idx !== -1) openReceipt(idx);
}

function openReceipt(idx) {
  const f = currentFeesData[idx];
  document.getElementById("rcp-institute").innerText = f.institute_name;
  document.getElementById("rcp-details").innerHTML = `
    <p><strong>Receipt No:</strong> ${f.receipt_no}</p>
    <p><strong>Student:</strong> ${f.student_name}</p>
    <p><strong>Guardian:</strong> ${f.parent_name}</p>
    <p><strong>Batch:</strong> ${f.batch_name}</p>
    <p><strong>Month:</strong> ${f.month}</p>
    <p><strong>Amount Paid:</strong> ₹${f.amount} (${f.payment_mode || "UPI"})</p>
    <p><strong>Settlement Date:</strong> ${f.paid_date || "Today"}</p>
  `;
  document.getElementById("receipt-modal").classList.remove("hidden");
}

function closeReceipt() {
  document.getElementById("receipt-modal").classList.add("hidden");
}

// --- TEST SCORE BROADCAST & CSV EXPORT ---
function exportTestsCsv() {
  if (!currentTestStudents.length) return alert("Select a batch with students first.");
  const testName = document.getElementById("test-name").value.trim() || "Weekly Assessment";
  const maxMarks = parseFloat(document.getElementById("test-max-marks").value) || 50;

  const rows = [
    ["Test Title", "Student", "Marks Obtained", "Max Marks", "Percentage"],
    ...currentTestStudents.map((s) => {
      const marks = parseFloat(document.getElementById(`score-${s.id}`)?.value) || 0;
      const pct = maxMarks ? ((marks / maxMarks) * 100).toFixed(1) : "0.0";
      return [testName, s.name, marks, maxMarks, `${pct}%`];
    }),
  ];
  downloadCsv(`elevate-test-scores.csv`, rows);
}

function refreshScorePreviews() {
  const maxMarks = parseFloat(document.getElementById("test-max-marks").value) || 50;
  let topperName = "—";
  let topperScore = -1;

  currentTestStudents.forEach((s) => {
    const val = parseFloat(document.getElementById(`score-${s.id}`)?.value);
    const pctEl = document.getElementById(`pct-${s.id}`);
    if (!isNaN(val)) {
      const pct = Math.round((val / maxMarks) * 100);
      if (pctEl) pctEl.innerText = `${pct}%`;
      if (val > topperScore) {
        topperScore = val;
        topperName = `${s.name} (${val}/${maxMarks})`;
      }
    } else if (pctEl) {
      pctEl.innerText = "—";
    }
  });

  document.getElementById("live-topper-readout").innerText = topperName;
}

async function loadTestStudents() {
  const batchId = document.getElementById("test-batch-select").value;
  const listDiv = document.getElementById("test-students-list");
  const btn = document.getElementById("broadcast-test-btn");
  document.getElementById("test-links-box").classList.add("hidden");
  document.getElementById("live-topper-readout").innerText = "—";

  if (!batchId) {
    listDiv.innerHTML = "";
    btn.classList.add("hidden");
    return;
  }

  const res = await fetch(`${API_URL}/batches/${batchId}/students`);
  currentTestStudents = await res.json();

  if (!currentTestStudents.length) {
    listDiv.innerHTML = `<p class="empty-msg">No students in this batch yet.</p>`;
    btn.classList.add("hidden");
    return;
  }

  listDiv.innerHTML = "";
  currentTestStudents.forEach((s) => {
    listDiv.innerHTML += `
      <div class="score-row">
        <strong>${s.name}</strong>
        <div class="score-right">
          <span class="pct-tag" id="pct-${s.id}">—</span>
          <input type="number" class="score-input" id="score-${s.id}" placeholder="Marks" oninput="refreshScorePreviews()" />
        </div>
      </div>
    `;
  });
  btn.classList.remove("hidden");
}

async function broadcastTestScores() {
  const batch_id = parseInt(document.getElementById("test-batch-select").value);
  const test_name = document.getElementById("test-name").value.trim() || "Weekly Assessment";
  const max_marks = parseInt(document.getElementById("test-max-marks").value) || 50;

  const scores = currentTestStudents.map((s) => ({
    student_id: s.id,
    marks_obtained: parseInt(document.getElementById(`score-${s.id}`).value) || 0,
  }));

  const res = await fetch(`${API_URL}/tests/broadcast?lang=${getMsgLang()}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ batch_id, test_name, max_marks, scores }),
  });
  const data = await res.json();

  const box = document.getElementById("test-links-box");
  const list = document.getElementById("test-links-list");
  list.innerHTML = "";

  if (data.report_cards.length) {
    const queueItems = data.report_cards.map((r) => ({
      label: `${r.student_name} (${r.score_text})`,
      url: r.whatsapp_link,
    }));

    list.innerHTML += `
      <button type="button" class="btn-send-all" id="test-send-all-btn">
        Send All Report Cards (${queueItems.length})
      </button>
      <div id="test-queue-status" class="queue-status hidden"></div>
    `;

    data.report_cards.forEach((r) => {
      list.innerHTML += `<a href="${r.whatsapp_link}" target="_blank" class="btn-wa">Send ${r.student_name} (${r.score_text})</a>`;
    });

    document.getElementById("test-send-all-btn").onclick = () =>
      sendAllWhatsAppQueue(queueItems, "test-queue-status");
  }

  box.classList.remove("hidden");
}