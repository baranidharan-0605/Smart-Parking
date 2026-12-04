/* ============================================================
   admin.js  -->  Admin dashboard logic (Module 6)
   Default credentials: username "baranidharan" / password "5555"
   (changeable from the Settings tab; only the admin who knows the
   current password can access the dashboard or change it.)
   ============================================================ */

function checkAdminAccess() {
  if (AdminAPI.isLoggedIn()) {
    document.getElementById("adminLoginWrapper").style.display = "none";
    document.getElementById("adminDashboard").style.display = "block";
    applyRoleRestrictions();
    showAdminTab("overview");
  } else {
    document.getElementById("adminLoginWrapper").style.display = "flex";
    document.getElementById("adminDashboard").style.display = "none";
  }
}
checkAdminAccess();

// Viewer role (delegated, read-only users) cannot add/remove slots,
// change the admin password, or grant/revoke anyone else's access.
function applyRoleRestrictions() {
  const isViewer = AdminAPI.getRole() === "viewer";
  document.getElementById("adminRoleLabel").textContent = isViewer
    ? "👁️ " + AdminAPI.getLabel() + " (view only)"
    : "🔑 " + AdminAPI.getLabel() + " (admin)";
  document.getElementById("viewOnlyBanner").style.display = isViewer ? "block" : "none";
  document.getElementById("settingsNavBtn").style.display = isViewer ? "none" : "inline-block";

  // Hide "add slot" form and "remove" buttons for viewers
  document.querySelectorAll(".admin-only-control").forEach((el) => {
    el.style.display = isViewer ? "none" : "";
  });
}

document.getElementById("adminLoginForm").addEventListener("submit", function (e) {
  e.preventDefault();
  const username = document.getElementById("adminUsername").value;
  const password = document.getElementById("adminPassword").value;
  const errorBox = document.getElementById("adminLoginError");

  const result = AdminAPI.login(username, password);
  if (!result.ok) {
    errorBox.textContent = result.message;
    return;
  }
  errorBox.textContent = "";
  document.getElementById("adminLoginForm").reset();
  checkAdminAccess();
});

function adminLogout() {
  AdminAPI.logout();
  checkAdminAccess();
}

/* ---------------- Tab switching ---------------- */
function showAdminTab(tab) {
  ["overview", "slots", "bookings", "notifications", "settings"].forEach((t) => {
    document.getElementById("admin-tab-" + t).style.display = t === tab ? "block" : "none";
  });
  if (tab === "overview") renderOverview();
  if (tab === "slots") renderAdminSlots();
  if (tab === "bookings") renderAdminBookings();
  if (tab === "notifications") renderAdminNotifications();
  if (tab === "settings") renderViewAdmins();
}

/* ============================================================
   OVERVIEW / ANALYTICS
   ============================================================ */
function renderOverview() {
  const a = AdminAPI.analytics();
  document.getElementById("statTotalSlots").textContent = a.totalSlots;
  document.getElementById("statAvailable").textContent = a.available;
  document.getElementById("statOccupied").textContent = a.occupied;
  document.getElementById("statBooked").textContent = a.booked;
  document.getElementById("statPendingReview").textContent = a.pendingReview;
  document.getElementById("statRefundsPending").textContent = a.refundsPending;
  document.getElementById("statUsers").textContent = a.totalUsers;
  document.getElementById("statBookings").textContent = a.totalBookings;
  document.getElementById("statCancelled").textContent = a.cancelledBookings;
  document.getElementById("statRevenue").textContent = "₹" + a.revenue;
}

/* ============================================================
   MANAGE SLOTS (extend capacity / remove bays)
   ============================================================ */
function renderAdminSlots() {
  const slots = IoTAPI.getSlots();
  const grid = document.getElementById("adminSlotsGrid");
  grid.innerHTML = "";
  slots.forEach((slot) => {
    const div = document.createElement("div");
    div.className = "slot-card " + slot.status;
    div.style.cursor = "default";
    div.innerHTML = `
      <div class="icon">🚗</div>
      <strong>${slot.name}</strong>
      <div style="font-size:12px;color:var(--text-light);">${slot.floor}</div>
      <div style="font-size:12px;">₹${slot.pricePerHour}/hr</div>
      <span class="status ${slot.status}">${slot.status}</span>
      <div class="admin-only-control" style="margin-top:8px;display:flex;gap:4px;justify-content:center;flex-wrap:wrap;">
        <button class="btn btn-sm btn-outline" onclick="adminSetSlotStatus('${slot.id}','available')">Available</button>
        <button class="btn btn-sm btn-outline" onclick="adminSetSlotStatus('${slot.id}','reserved')">Reserved</button>
        <button class="btn btn-sm btn-outline" onclick="adminSetSlotStatus('${slot.id}','occupied')">Occupied</button>
      </div>
      <br/>
      <button class="btn btn-sm btn-danger admin-only-control" style="margin-top:8px;" onclick="deleteSlot('${slot.id}')">Remove</button>
    `;
    grid.appendChild(div);
  });
  applyRoleRestrictions(); // re-hide admin-only controls for viewers after re-render
}

// Manual admin override — sets a bay's status directly. Lets the admin
// free a stuck bay, or mark one Reserved/Occupied for any reason, without
// needing a booking to drive it.
function adminSetSlotStatus(slotId, status) {
  if (!AdminAPI.isFullAdmin()) return; // safety guard — viewers cannot change slot status
  const result = IoTAPI.adminSetSlotStatus(slotId, status);
  if (!result.ok) {
    showToast(result.message || "Could not update slot status.");
    return;
  }
  renderAdminSlots();
  renderOverview();
  showToast(`Slot marked as ${status}.`);
}

function addSlot() {
  if (!AdminAPI.isFullAdmin()) return; // safety guard — viewers cannot add slots
  const name = document.getElementById("newSlotName").value.trim();
  const floor = document.getElementById("newSlotFloor").value.trim();
  const price = document.getElementById("newSlotPrice").value;
  const errorBox = document.getElementById("addSlotError");
  errorBox.textContent = "";

  if (!name || !floor || !price) {
    errorBox.textContent = "Please fill in bay name, floor and price.";
    return;
  }
  IoTAPI.addSlot({ name, floor, pricePerHour: price });
  document.getElementById("newSlotName").value = "";
  document.getElementById("newSlotFloor").value = "";
  document.getElementById("newSlotPrice").value = "";
  renderAdminSlots();
  renderOverview();
  showToast("New slot added — capacity extended.");
}

function deleteSlot(slotId) {
  if (!AdminAPI.isFullAdmin()) return; // safety guard — viewers cannot remove slots
  if (!confirm("Remove this parking bay? This cannot be undone.")) return;
  IoTAPI.removeSlot(slotId);
  renderAdminSlots();
  renderOverview();
}

/* ============================================================
   ALL BOOKINGS (admin view) + payment proof review
   ============================================================ */
function renderAdminBookings() {
  const bookings = BookingAPI.getBookings().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const users = JSON.parse(localStorage.getItem("spbs_users") || "[]");
  const tbody = document.getElementById("adminBookingsBody");
  tbody.innerHTML = "";

  bookings.forEach((b) => {
    const user = users.find((u) => u.id === b.userId);
    const badgeClass = b.status === "confirmed" ? "confirmed" : b.status === "cancelled" ? "cancelled" : "pending";
    const statusLabel =
      b.status === "payment-review" ? "Under Review" : b.status === "pending-payment" ? "Pending Payment" : b.status;

    const proofCell = b.proof
      ? `<button class="btn btn-sm btn-outline" onclick="openProof('${b.id}')">📎 ${b.proof.fileName}</button>`
      : `<span style="font-size:12px;color:var(--text-light);">Not uploaded</span>`;

    let refundCell = `<span style="color:var(--text-light);">—</span>`;
    if (b.refund) {
      if (b.refund.status === "pending") {
        const due = new Date(b.refund.dueDate).toLocaleDateString();
        refundCell =
          `<span class="badge pending">Refund Pending</span><br><small style="color:var(--text-light);">Due by ${due}</small><br>` +
          `<button class="btn btn-sm btn-success admin-only-control" style="margin-top:4px;" onclick="confirmRefund('${b.id}')">Confirm Refunded</button>`;
      } else {
        const on = new Date(b.refund.refundedAt).toLocaleDateString();
        refundCell = `<span class="badge confirmed">Refunded</span><br><small style="color:var(--text-light);">On ${on} by ${b.refund.refundedBy || "admin"}</small>`;
      }
    }

    const actionCell =
      b.status === "payment-review"
        ? `<button class="btn btn-sm btn-success admin-only-control" onclick="approveBooking('${b.id}')">Mark as Paid</button>`
        : "";

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${b.id}</td>
      <td>${user ? user.name : "Unknown"}</td>
      <td>${b.slotName} <br><small style="color:var(--text-light);">${b.floor}</small></td>
      <td>${b.vehicleNumber}</td>
      <td>${b.date}<br><small>${b.startTime}</small></td>
      <td>₹${b.amount}</td>
      <td><span class="badge ${badgeClass}">${statusLabel}</span></td>
      <td>${proofCell}</td>
      <td>${refundCell}</td>
      <td>${actionCell}</td>
    `;
    tbody.appendChild(tr);
  });
  applyRoleRestrictions(); // hide "Mark as Paid" / "Confirm Refunded" for view-only admins
}

let activeProofBookingId = null;

async function openProof(bookingId) {
  const booking = BookingAPI.getBookings().find((b) => b.id === bookingId);
  if (!booking || !booking.proof) return;
  activeProofBookingId = bookingId;

  document.getElementById("proofMeta").textContent =
    `${booking.proof.fileName} · ${formatFileSize(booking.proof.fileSize)} · Booking ${booking.id}`;

  const preview = document.getElementById("proofPreview");
  preview.innerHTML = `<p style="color:var(--text-light);">Loading file...</p>`;

  const record = await FileStore.getProof(booking.proof.proofId);
  if (!record) {
    preview.innerHTML = `<p style="color:var(--danger);">File not found in storage.</p>`;
  } else {
    const url = URL.createObjectURL(record.blob);
    if (record.fileType && record.fileType.startsWith("image/")) {
      preview.innerHTML = `<img src="${url}" style="max-width:100%;max-height:340px;border-radius:8px;border:1px solid var(--border);" />`;
    } else {
      preview.innerHTML = `<a class="btn" href="${url}" target="_blank" rel="noopener">📄 Open / Download File</a>`;
    }
  }

  const approveBtn = document.getElementById("proofApproveBtn");
  approveBtn.style.display = booking.status === "payment-review" && AdminAPI.isFullAdmin() ? "block" : "none";

  openModal("proofModal");
}

function approveFromModal() {
  if (!activeProofBookingId) return;
  approveBooking(activeProofBookingId);
  closeModal("proofModal");
}

// The ONLY place a booking becomes "confirmed" — admin reviews the
// uploaded proof and marks it as paid. Users cannot self-confirm.
function approveBooking(bookingId) {
  if (!AdminAPI.isFullAdmin()) return; // safety guard — viewers cannot approve payments
  if (!confirm("Confirm that you have verified this payment proof and want to mark this booking as paid?")) return;
  const result = BookingAPI.approvePayment(bookingId);
  if (!result.ok) {
    showToast(result.message || "Could not confirm payment.");
    return;
  }
  showToast("Booking marked as paid. Entry is now allowed.");
  renderAdminBookings();
  renderOverview();
}

// The ONLY place a refund moves from "pending" to "refunded" — admin
// confirms the money has actually been sent back to the user.
function confirmRefund(bookingId) {
  if (!AdminAPI.isFullAdmin()) return; // safety guard — viewers cannot confirm refunds
  if (!confirm("Confirm that this refund has been processed and sent back to the user?")) return;
  const result = BookingAPI.markRefunded(bookingId);
  if (!result.ok) {
    showToast(result.message || "Could not confirm refund.");
    return;
  }
  showToast("Refund confirmed. The user has been notified.");
  renderAdminBookings();
  renderOverview();
}

function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

/* ============================================================
   NOTIFICATIONS / ALERTS
   ============================================================ */
function renderAdminNotifications() {
  const notifs = NotifAPI.getAll();
  const box = document.getElementById("adminNotifList");
  box.innerHTML = "";
  if (!notifs.length) {
    box.innerHTML = `<p style="color:var(--text-light);">No notifications yet.</p>`;
    return;
  }
  notifs.forEach((n) => {
    const div = document.createElement("div");
    div.className = "notif-item" + (n.type === "alert" ? " alert" : "");
    div.innerHTML = `${n.message}<span class="time">${timeAgo(n.time)}</span>`;
    box.appendChild(div);
  });
}

/* ============================================================
   SETTINGS — change admin password
   ============================================================ */
function changeAdminPassword() {
  if (!AdminAPI.isFullAdmin()) return; // safety guard — viewers cannot change the password
  const current = document.getElementById("curAdminPassword").value;
  const newPw = document.getElementById("newAdminPassword").value;
  const confirmPw = document.getElementById("confirmAdminPassword").value;
  const errorBox = document.getElementById("changePwError");
  const successBox = document.getElementById("changePwSuccess");
  errorBox.textContent = "";
  successBox.textContent = "";

  if (!newPw || newPw.length < 4) {
    errorBox.textContent = "New password must be at least 4 characters.";
    return;
  }
  if (newPw !== confirmPw) {
    errorBox.textContent = "New password and confirmation do not match.";
    return;
  }
  const result = AdminAPI.changePassword(current, newPw);
  if (!result.ok) {
    errorBox.textContent = result.message;
    return;
  }
  successBox.textContent = "Password updated successfully.";
  document.getElementById("curAdminPassword").value = "";
  document.getElementById("newAdminPassword").value = "";
  document.getElementById("confirmAdminPassword").value = "";
}

/* ============================================================
   DELEGATED VIEW-ONLY ADMIN ACCESS
   ============================================================ */
function renderViewAdmins() {
  const list = AdminAPI.listViewAdmins();
  const box = document.getElementById("viewAdminsList");
  box.innerHTML = "";
  if (!list.length) {
    box.innerHTML = `<p style="color:var(--text-light);font-size:13px;">No users have been granted access yet.</p>`;
    return;
  }
  list.forEach((email) => {
    const tag = document.createElement("span");
    tag.className = "vehicle-tag";
    tag.innerHTML = `👁️ ${email} <button onclick="revokeView('${email}')">✕</button>`;
    box.appendChild(tag);
  });
}

function grantView() {
  if (!AdminAPI.isFullAdmin()) return; // safety guard
  const email = document.getElementById("grantViewEmail").value.trim();
  const errorBox = document.getElementById("grantViewError");
  errorBox.textContent = "";

  if (!email) {
    errorBox.textContent = "Please enter the user's login email.";
    return;
  }
  const result = AdminAPI.grantViewAccess(email);
  if (!result.ok) {
    errorBox.textContent = result.message;
    return;
  }
  document.getElementById("grantViewEmail").value = "";
  renderViewAdmins();
  showToast("View access granted.");
}

function revokeView(email) {
  if (!AdminAPI.isFullAdmin()) return; // safety guard
  if (!confirm(`Revoke dashboard access for ${email}?`)) return;
  AdminAPI.revokeViewAccess(email);
  renderViewAdmins();
  showToast("View access revoked.");
}

/* ---------------- live refresh while dashboard open ---------------- */
setInterval(() => {
  if (!AdminAPI.isLoggedIn()) return;
  BookingAPI.tickEntryLifecycle(); // sends the overstay alert only — no auto status changes
  const overviewVisible = document.getElementById("admin-tab-overview").style.display !== "none";
  const slotsVisible = document.getElementById("admin-tab-slots").style.display !== "none";
  const bookingsVisible = document.getElementById("admin-tab-bookings").style.display !== "none";
  const notifsVisible = document.getElementById("admin-tab-notifications").style.display !== "none";
  if (overviewVisible) renderOverview();
  if (slotsVisible) renderAdminSlots();
  if (bookingsVisible) renderAdminBookings();
  if (notifsVisible) renderAdminNotifications();
}, 6000);

/* ---------------- Modal helpers ---------------- */
function openModal(id) {
  document.getElementById(id).classList.add("open");
}
function closeModal(id) {
  document.getElementById(id).classList.remove("open");
}
