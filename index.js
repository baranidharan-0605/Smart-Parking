/* ============================================================
   index.js  -->  Logic for signup / login page (Module 1)
   ============================================================ */

// If already logged in, skip straight to dashboard
(function redirectIfLoggedIn() {
  if (AuthAPI.currentUser()) {
    window.location.href = "dashboard.html";
  }
})();

function switchTab(tab) {
  const loginForm = document.getElementById("loginForm");
  const signupForm = document.getElementById("signupForm");
  const tabLoginBtn = document.getElementById("tabLoginBtn");
  const tabSignupBtn = document.getElementById("tabSignupBtn");

  if (tab === "login") {
    loginForm.style.display = "block";
    signupForm.style.display = "none";
    tabLoginBtn.classList.add("active");
    tabSignupBtn.classList.remove("active");
  } else {
    loginForm.style.display = "none";
    signupForm.style.display = "block";
    tabLoginBtn.classList.remove("active");
    tabSignupBtn.classList.add("active");
  }
}

/* ---------------- LOGIN ---------------- */
document.getElementById("loginForm").addEventListener("submit", function (e) {
  e.preventDefault();
  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;
  const errorBox = document.getElementById("loginError");
  errorBox.textContent = "";

  const result = AuthAPI.login(email, password);
  if (!result.ok) {
    errorBox.textContent = result.message;
    return;
  }
  window.location.href = "dashboard.html";
});

/* ---------------- SIGNUP ---------------- */
document.getElementById("signupForm").addEventListener("submit", function (e) {
  e.preventDefault();
  const name = document.getElementById("suName").value.trim();
  const email = document.getElementById("suEmail").value.trim();
  const phone = document.getElementById("suPhone").value.trim();
  const password = document.getElementById("suPassword").value;
  const confirmPassword = document.getElementById("suConfirmPassword").value;
  const errorBox = document.getElementById("signupError");
  const successBox = document.getElementById("signupSuccess");
  errorBox.textContent = "";
  successBox.textContent = "";

  if (password !== confirmPassword) {
    errorBox.textContent = "Passwords do not match.";
    return;
  }

  const result = AuthAPI.signup({ name, email, password, phone });
  if (!result.ok) {
    errorBox.textContent = result.message;
    return;
  }

  successBox.textContent = "Account created successfully! Please login.";
  document.getElementById("signupForm").reset();
  setTimeout(() => switchTab("login"), 1200);
});
