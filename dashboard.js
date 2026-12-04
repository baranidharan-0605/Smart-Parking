/* ============================================================
   dashboard.js  -->  User dashboard logic
   Modules covered: Auth/Profile(1), slot availability(2, manual — no
                     physical sensors), Booking(3), Payment(5 — proof
                     upload, confirmed only after admin review)
   ============================================================ */

const currentUser = requireLogin();
let selectedSlotId = null;
let pendingBookingId = null;

document.getElementById("welcomeText").textContent = currentUser
  ? "Hi, " + currentUser.name.split(" ")[0]
  : "";

function logout() {
  AuthAPI.logout();
  window.location.href = "index.html";
}

/* ---------------- Tab switching ---------------- */
function showTab(tab) {
  ["slots", "bookings", "notifications", "profile"].forEach((t) => {
    document.getElementById("tab-" + t).style.display = t === tab ? "block" : "none";
  });
  if (tab === "slots") renderSlots();
  if (tab === "bookings") renderBookings();
  if (tab === "profile") renderProfile();
  if (tab === "notifications") {
    renderUserNotifications();
    markNotificationsSeen();
  }
}

/* ============================================================
   MODULE 2: SLOT AVAILABILITY (manually controlled — no physical sensors)
   ============================================================ */
function renderSlots() {
  const slots = IoTAPI.getSlots();
  const grid = document.getElementById("slotsGrid");
  grid.innerHTML = "";

  slots.forEach((slot) => {
    const div = document.createElement("div");
    div.className = "slot-card " + slot.status;
    div.innerHTML = `
      <div class="icon">🚗</div>
      <strong>${slot.name}</strong>
      <div style="font-size:12px;color:var(--text-light);">${slot.floor}</div>
      <div style="font-size:12px;">₹${slot.pricePerHour}/hr</div>
      <span class="status ${slot.status}">${slot.status}</span>
    `;
    if (slot.status === "available") {
      div.onclick = () => openBookingModal(slot.id);
    }
    grid.appendChild(div);
  });
}

// Poll for the admin overstay alert (no automatic slot status changes —
// those only happen via explicit Book / Enter / Leave / Cancel actions).
setInterval(() => {
  BookingAPI.tickEntryLifecycle();
  if (document.getElementById("tab-slots").style.display !== "none") {
    renderSlots();
  }
}, 6000);

/* ============================================================
   MODULE 3: BOOKING
   ============================================================ */
function openBookingModal(slotId) {
  const slot = IoTAPI.getSlots().find((s) => s.id === slotId);
  if (!slot || slot.status !== "available" || slot.activeBookingId) {
    showToast("Sorry, this slot was just taken. Pick another.");
    renderSlots();
    return;
  }
  selectedSlotId = slotId;
  document.getElementById("bookSlotName").textContent = slot.name;
  document.getElementById("bookSlotMeta").textContent = `${slot.floor} · ₹${slot.pricePerHour}/hour`;
  document.getElementById("bookingError").textContent = "";

  // populate vehicle dropdown
  const vSelect = document.getElementById("bookVehicleSelect");
  vSelect.innerHTML = "";
  if (!currentUser.vehicles.length) {
    vSelect.innerHTML = `<option value="">No vehicle on file — add one in Profile</option>`;
  } else {
    currentUser.vehicles.forEach((v) => {
      const opt = document.createElement("option");
      opt.value = v.number;
      opt.textContent = `${v.number} (${v.type})`;
      vSelect.appendChild(opt);
    });
  }

  // defaults
  const today = new Date().toISOString().split("T")[0];
  document.getElementById("bookDate").value = today;
  document.getElementById("bookDate").min = today;
  const now = new Date();
  document.getElementById("bookStartTime").value =
    String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
  document.getElementById("bookDuration").value = "1";
  updateAmountPreview(slot);

  document.getElementById("bookDuration").onchange = () => updateAmountPreview(slot);

  openModal("bookingModal");
}

function updateAmountPreview(slot) {
  const hours = Number(document.getElementById("bookDuration").value);
  document.getElementById("bookAmountPreview").textContent = "₹" + slot.pricePerHour * hours;
}

function submitBooking() {
  const errorBox = document.getElementById("bookingError");
  const vehicleNumber = document.getElementById("bookVehicleSelect").value;
  const date = document.getElementById("bookDate").value;
  const startTime = document.getElementById("bookStartTime").value;
  const durationHours = document.getElementById("bookDuration").value;

  if (!vehicleNumber) {
    errorBox.textContent = "Please add / select a vehicle first.";
    return;
  }
  if (!date || !startTime) {
    errorBox.textContent = "Please choose date and time.";
    return;
  }

  const result = BookingAPI.createBooking({
    userId: currentUser.id,
    slotId: selectedSlotId,
    vehicleNumber,
    date,
    startTime,
    durationHours,
  });

  if (!result.ok) {
    errorBox.textContent = result.message;
    return;
  }

  closeModal("bookingModal");
  openPaymentModal(result.booking);
}

/* ============================================================
   MODULE 5: PAYMENT GATEWAY (QR + uploaded proof, admin-verified)
   ============================================================ */
function openPaymentModal(booking) {
  pendingBookingId = booking.id;
  document.getElementById("payBookingId").textContent = booking.id;
  document.getElementById("payAmount").textContent = "₹" + booking.amount;
  document.getElementById("payQrImage").src = PaymentAPI.getQrImage();
  document.getElementById("paymentError").textContent = "";
  document.getElementById("paymentSuccessMsg").textContent = "";
  document.getElementById("paymentProofInput").value = "";
  openModal("paymentModal");
}

// User uploads a screenshot/receipt of their payment (max 30 MB) to cloud
// file storage. The booking moves to "payment-review" and waits for the
// admin to open it and mark it as paid — the user cannot self-confirm.
async function submitPaymentProof() {
  const errorBox = document.getElementById("paymentError");
  errorBox.textContent = "";
  const input = document.getElementById("paymentProofInput");
  const file = input.files && input.files[0];

  if (!file) {
    errorBox.textContent = "Please choose a payment screenshot or PDF receipt to upload.";
    return;
  }
  if (file.size > FileStore.MAX_BYTES) {
    errorBox.textContent = "File is too large — please upload a file under 30 MB.";
    return;
  }

  const bookings = BookingAPI.getBookings();
  const booking = bookings.find((b) => b.id === pendingBookingId);
  if (!booking) return;

  const upload = await FileStore.saveProof(booking.id, file);
  if (!upload.ok) {
    errorBox.textContent = upload.message;
    return;
  }

  BookingAPI.submitPaymentProof(booking.id, upload.proofId, {
    fileName: upload.fileName,
    fileSize: upload.fileSize,
  });

  closeModal("paymentModal");
  showProofSubmitted(booking, upload);
  renderBookings();
}

function showProofSubmitted(booking, upload) {
  document.getElementById("receiptContent").innerHTML = `
    <div class="card" style="border:none;box-shadow:none;padding:0;">
      <p><strong>Booking ID:</strong> ${booking.id}</p>
      <p><strong>Slot:</strong> ${booking.slotName} (${booking.floor})</p>
      <p><strong>Vehicle:</strong> ${booking.vehicleNumber}</p>
      <p><strong>Amount:</strong> ₹${booking.amount}</p>
      <p><strong>File Uploaded:</strong> ${upload.fileName} (${formatFileSize(upload.fileSize)})</p>
      <p style="color:var(--text-light);font-size:13px;margin-top:10px;">
        Your booking status is now <strong>Payment Under Review</strong>. Once the
        admin verifies your proof and marks it as paid, entry will be allowed.
      </p>
    </div>
  `;
  openModal("receiptModal");
}

function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

/* ============================================================
   MY BOOKINGS (view / cancel with refund)
   ============================================================ */
function renderBookings() {
  const bookings = BookingAPI.getUserBookings(currentUser.id).sort(
    (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
  );
  const tbody = document.getElementById("bookingsTableBody");
  const noMsg = document.getElementById("noBookingsMsg");
  tbody.innerHTML = "";

  if (!bookings.length) {
    noMsg.style.display = "block";
    return;
  }
  noMsg.style.display = "none";

  bookings.forEach((b) => {
    const tr = document.createElement("tr");
    const canCancel = b.status !== "cancelled" && b.entryStatus !== "completed";
    const badgeClass =
      b.status === "confirmed" ? "confirmed" : b.status === "cancelled" ? "cancelled" : "pending";
    const statusLabel =
      b.status === "payment-review" ? "Under Review" : b.status === "pending-payment" ? "Pending Payment" : b.status;

    let entryCell;
    if (b.status === "cancelled") {
      entryCell = `<span class="badge cancelled">— N/A</span>`;
    } else if (b.status !== "confirmed") {
      entryCell = `<span class="badge pending">⛔ Blocked</span>`;
    } else if (b.entryStatus === "occupied") {
      entryCell = `<span class="badge confirmed">🚗 Checked In</span>`;
    } else if (b.entryStatus === "completed") {
      entryCell = `<span class="badge confirmed">✅ Completed</span>`;
    } else if (b.entryStatus === "reserved") {
      entryCell = `<span class="badge pending">🅿️ Reserved</span>`;
    } else {
      entryCell = `<span class="badge confirmed">✅ Allowed</span>`;
    }

    let actionCell = "";
    if (b.status === "pending-payment") {
      actionCell += `<button class="btn btn-sm" onclick="resumePayment('${b.id}')">Upload Payment Proof</button>`;
    } else if (b.status === "payment-review") {
      actionCell += `<span style="font-size:11px;color:var(--text-light);">📤 ${b.proof ? b.proof.fileName : "Proof"} sent — awaiting admin</span>`;
    } else if (b.status === "confirmed") {
      const { start, end } = BookingAPI.getWindow(b);
      const now = new Date();
      if (b.entryStatus === "occupied") {
        actionCell += `<button class="btn btn-sm btn-success" onclick="leaveSlotAction('${b.id}')">Leave Slot</button>`;
      } else if (b.entryStatus !== "completed" && now >= start && now < end) {
        actionCell += `<button class="btn btn-sm btn-success" onclick="enterSlotAction('${b.id}')">Enter Slot</button>`;
      } else if (b.entryStatus === "not_entered" && now < start) {
        actionCell += `<span style="font-size:11px;color:var(--text-light);">Starts at ${b.startTime}</span>`;
      }
    }
    if (canCancel) {
      actionCell += ` <button class="btn btn-sm btn-danger" onclick="cancelBooking('${b.id}')">Cancel</button>`;
    }

    let refundCell = `<span style="color:var(--text-light);">—</span>`;
    if (b.refund) {
      if (b.refund.status === "pending") {
        const due = new Date(b.refund.dueDate).toLocaleDateString();
        refundCell = `<span class="badge pending">Refund Pending</span><br><small style="color:var(--text-light);">By ${due} (within 2 days)</small>`;
      } else {
        const on = new Date(b.refund.refundedAt).toLocaleDateString();
        refundCell = `<span class="badge confirmed">Refunded</span><br><small style="color:var(--text-light);">On ${on}</small>`;
      }
    }

    const durationLabel = formatDurationHours(b.durationHours);
    let amountCell = `₹${b.amount}`;
    if (b.extensions && b.extensions.length) {
      const extraMinutes = b.extensions.reduce((sum, e) => sum + e.minutes, 0);
      const extraAmount = b.extensions.reduce((sum, e) => sum + e.amount, 0);
      const autoNote = b.extensions.some((e) => e.type === "auto") ? " (incl. auto)" : "";
      amountCell += `<br><small style="color:var(--warning);">+${extraMinutes} min / +₹${extraAmount} extended${autoNote}</small>`;
    }

    tr.innerHTML = `
      <td>${b.id}</td>
      <td>${b.slotName} <br><small style="color:var(--text-light);">${b.floor}</small></td>
      <td>${b.vehicleNumber}</td>
      <td>${b.date}<br><small>${b.startTime}</small></td>
      <td>${durationLabel}</td>
      <td>${amountCell}</td>
      <td><span class="badge ${badgeClass}">${statusLabel}</span></td>
      <td>${entryCell}</td>
      <td>${refundCell}</td>
      <td>${actionCell}</td>
    `;
    tbody.appendChild(tr);
  });
}

// Formats a possibly-fractional hour count (after +10/20/30 min
// extensions) as e.g. "1h 20m" instead of "1.3333333333333333 hr".
function formatDurationHours(durationHours) {
  const totalMinutes = Math.round(durationHours * 60);
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hrs && mins) return `${hrs}h ${mins}m`;
  if (hrs) return `${hrs}h`;
  return `${mins}m`;
}

// Refresh My Bookings live so a status change made by the admin (payment
// confirmed), the booking window starting, or an overstay all show up
// here automatically without the user reloading.
let overstayModalOpenFor = null; // booking id currently showing the Alert 1 prompt

setInterval(() => {
  BookingAPI.tickEntryLifecycle();
  checkOverstayForCurrentUser();
  if (document.getElementById("tab-bookings").style.display !== "none") {
    renderBookings();
  }
}, 5000);

// Checks the current user's own bookings for an overstay situation and
// shows the right popup:
//  - Alert 2 (auto-extended notice) takes priority if one is pending.
//  - Otherwise, Alert 1 (extend your time?) shows once per overstay and
//    stays open until the user extends, or is closed automatically once
//    they leave / it gets auto-extended.
function checkOverstayForCurrentUser() {
  if (!currentUser) return;
  const myBookings = BookingAPI.getBookings().filter((b) => b.userId === currentUser.id);

  const autoExtended = myBookings.find((b) => b.autoExtendedAckPending);
  if (autoExtended) {
    closeModal("overstayModal");
    overstayModalOpenFor = null;
    const lastExt = autoExtended.extensions[autoExtended.extensions.length - 1];
    document.getElementById("autoExtendMsg").textContent =
      `You didn't respond in time, so your booking ${autoExtended.id} (slot ${autoExtended.slotName}) ` +
      `was automatically extended by ${lastExt.minutes} minutes. An extra ₹${lastExt.amount} has been ` +
      `added to your bill — please settle it and move your vehicle as soon as possible.`;
    openModal("autoExtendModal");
    BookingAPI.acknowledgeAutoExtension(autoExtended.id);
    renderBookings();
    return;
  }

  const overstaying = myBookings.find((b) => {
    if (b.status !== "confirmed" || b.entryStatus !== "occupied") return false;
    const { end } = BookingAPI.getWindow(b);
    return new Date() >= end;
  });

  if (overstaying) {
    if (overstayModalOpenFor !== overstaying.id) {
      overstayModalOpenFor = overstaying.id;
      document.getElementById("overstaySlotName").textContent = overstaying.slotName;
      document.getElementById("overstayGraceMinutes").textContent = OVERSTAY_GRACE_MINUTES;
      openModal("overstayModal");
    }
  } else if (overstayModalOpenFor) {
    closeModal("overstayModal");
    overstayModalOpenFor = null;
  }
}

// Handles the +10 / +20 / +30 min buttons on the Alert 1 modal.
function extendCurrentBooking(minutes) {
  if (!overstayModalOpenFor) return;
  const result = BookingAPI.extendBooking(overstayModalOpenFor, minutes);
  closeModal("overstayModal");
  overstayModalOpenFor = null;
  if (!result.ok) {
    showToast(result.message);
    return;
  }
  showToast(`Extended by ${minutes} min — ₹${result.extraAmount} added to your bill.`);
  renderBookings();
}

// User checks in once they've physically parked in their reserved bay.
function enterSlotAction(bookingId) {
  const result = BookingAPI.enterSlot(bookingId);
  if (!result.ok) {
    showToast(result.message);
    return;
  }
  showToast("Checked in — slot marked as Occupied.");
  renderBookings();
  renderSlots();
}

// User leaves the bay — back to Reserved if time remains, or Available
// if their booked time is already up.
function leaveSlotAction(bookingId) {
  const result = BookingAPI.leaveSlot(bookingId);
  if (!result.ok) {
    showToast(result.message);
    return;
  }
  if (overstayModalOpenFor === bookingId) {
    closeModal("overstayModal");
    overstayModalOpenFor = null;
  }
  showToast("You've left the slot.");
  renderBookings();
  renderSlots();
}

function resumePayment(bookingId) {
  const booking = BookingAPI.getBookings().find((b) => b.id === bookingId);
  if (booking) openPaymentModal(booking);
}

function cancelBooking(bookingId) {
  if (!confirm("Cancel this booking? If already paid, the refund will be processed within 2 days.")) return;
  const result = BookingAPI.cancelBooking(bookingId);
  if (result.ok) {
    showToast(
      result.refundPending
        ? "Booking cancelled. Your payment will be refunded within 2 days."
        : "Booking cancelled."
    );
    renderBookings();
    renderSlots();
  }
}

/* ============================================================
   MODULE 1: PROFILE & VEHICLES
   ============================================================ */
function renderProfile() {
  const user = AuthAPI.currentUser();
  document.getElementById("profileName").value = user.name;
  document.getElementById("profilePhone").value = user.phone || "";
  document.getElementById("profileEmail").value = user.email;

  const list = document.getElementById("vehicleList");
  list.innerHTML = "";
  if (!user.vehicles.length) {
    list.innerHTML = `<p style="color:var(--text-light);font-size:13px;">No vehicles added yet.</p>`;
  } else {
    user.vehicles.forEach((v) => {
      const tag = document.createElement("span");
      tag.className = "vehicle-tag";
      tag.innerHTML = `🚘 ${v.number} · ${v.type} <button onclick="removeVehicle('${v.id}')">✕</button>`;
      list.appendChild(tag);
    });
  }
}

function saveProfile() {
  const name = document.getElementById("profileName").value.trim();
  const phone = document.getElementById("profilePhone").value.trim();
  AuthAPI.updateUser(currentUser.id, { name, phone });
  document.getElementById("profileSaveMsg").textContent = "Profile updated.";
  document.getElementById("welcomeText").textContent = "Hi, " + name.split(" ")[0];
  setTimeout(() => (document.getElementById("profileSaveMsg").textContent = ""), 2000);
}

function addVehicle() {
  const number = document.getElementById("newVehicleNumber").value.trim();
  const type = document.getElementById("newVehicleType").value;
  const errorBox = document.getElementById("vehicleError");
  errorBox.textContent = "";

  if (!number) {
    errorBox.textContent = "Please enter a vehicle number.";
    return;
  }
  const result = AuthAPI.addVehicle(currentUser.id, number, type);
  if (!result.ok) {
    errorBox.textContent = result.message;
    return;
  }
  document.getElementById("newVehicleNumber").value = "";
  renderProfile();
  showToast("Vehicle added.");
}

function removeVehicle(vehicleId) {
  AuthAPI.removeVehicle(currentUser.id, vehicleId);
  renderProfile();
  showToast("Vehicle removed.");
}

/* ============================================================
   NOTIFICATIONS (system-wide — every user sees admin/system updates:
   new slots added, capacity changes, price changes, alerts etc.)
   ============================================================ */
function seenKey() {
  return "spbs_notif_seen_" + currentUser.id;
}

function getLastSeenTime() {
  return localStorage.getItem(seenKey()) || "1970-01-01T00:00:00.000Z";
}

function markNotificationsSeen() {
  localStorage.setItem(seenKey(), new Date().toISOString());
  updateNotifBadge();
}

function renderUserNotifications() {
  const notifs = NotifAPI.getAll();
  const box = document.getElementById("userNotifList");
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

function updateNotifBadge() {
  const lastSeen = new Date(getLastSeenTime()).getTime();
  const unread = NotifAPI.getAll().filter((n) => new Date(n.time).getTime() > lastSeen).length;
  const badge = document.getElementById("notifBadge");
  if (unread > 0) {
    badge.style.display = "inline-block";
    badge.textContent = unread > 9 ? "9+" : unread;
  } else {
    badge.style.display = "none";
  }
}

// Poll for new global notifications (e.g. admin adds a slot, price change,
// cancellations elsewhere) so every user's badge stays live.
setInterval(updateNotifBadge, 5000);
updateNotifBadge();

/* ---------------- Modal helpers ---------------- */
function openModal(id) {
  document.getElementById(id).classList.add("open");
}
function closeModal(id) {
  document.getElementById(id).classList.remove("open");
}

/* ---------------- init ---------------- */
BookingAPI.tickEntryLifecycle();
checkOverstayForCurrentUser();
showTab("slots");
