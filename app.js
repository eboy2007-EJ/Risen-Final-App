const authScreen = document.querySelector("#auth-screen");
const dashboard = document.querySelector("#dashboard-box");
const loginForm = document.querySelector("#login-panel");
const loginEmailInput = document.querySelector("#login-email");
const loginPasswordInput = document.querySelector("#login-password");
const signupForm = document.querySelector("#signup-panel");
const signupEmailInput = document.querySelector("#signup-email");
const signupPasswordInput = document.querySelector("#signup-password");
const signupExistingMessage = document.querySelector("#signup-existing-message");
const signupSubmitLabel = document.querySelector("#signup-submit-label");
const profileFirstName = document.querySelector("#profile-first-name");
const profileLastName = document.querySelector("#profile-last-name");
const profileEmailInput = document.querySelector("#profile-email-display");
const profileJobTitle = document.querySelector("#profile-job-title");
const profileTimezone = document.querySelector("#profile-timezone");
const resetForm = document.querySelector("#reset-form");
const confirmResetForm = document.querySelector("#confirm-reset-form");
const toastRegion = document.querySelector("#toast-region");
const deleteModal = document.querySelector("#delete-modal");
const deleteModalCancel = document.querySelector("#delete-modal-cancel");
const deleteModalConfirm = document.querySelector("#delete-modal-confirm");
const sidebar = document.querySelector("#sidebar");
const sidebarBackdrop = document.querySelector("#sidebar-backdrop");
let currentUser = null;
let isDemoMode = false;
let toastTimer;
let deleteModalTrigger = null;
let signupLoginMode = false;
let existingSignupEmail = "";
let autofillLoginAllowed = false;
let autofillLoginSubmitted = false;

document.querySelector("#current-year").textContent = new Date().getFullYear();
document.querySelectorAll(".footer-year").forEach((year) => {
  year.textContent = new Date().getFullYear();
});
document.querySelector("#today-label").textContent = new Intl.DateTimeFormat(
  undefined,
  { weekday: "short", month: "short", day: "numeric" }
).format(new Date());

function showToast(message, type = "success") {
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  const icon = document.createElement("span");
  icon.className = "toast-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = type === "error" ? "!" : "✓";
  const text = document.createElement("span");
  text.className = "toast-message";
  text.textContent = message;
  toast.append(icon, text);
  toastRegion.append(toast);
  window.setTimeout(() => toast.remove(), 4200);
}

const googleAuthMessages = {
  "account-not-found": "No account is registered with that Google email. Create an account with this email first.",
  cancelled: "Google sign-in was cancelled.",
  failed: "Google sign-in failed. Please try again.",
  "invalid-state": "Google sign-in could not be verified. Please try again.",
  unverified: "Google sign-in requires a verified email address."
};
const googleAuthResult = new URLSearchParams(window.location.search).get("google_auth");
if (googleAuthResult && googleAuthMessages[googleAuthResult]) {
  showToast(googleAuthMessages[googleAuthResult], "error");
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.hash}`);
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("The server returned an unreadable response. Please try again.");
  }
  if (!response.ok) {
    const error = new Error(data.message || `Request failed (${response.status}). Please try again.`);
    error.status = response.status;
    throw error;
  }
  return data;
}

const loginSuccessEmail = new URLSearchParams(window.location.search).get("login_success");
if (loginSuccessEmail) {
  window.history.replaceState({}, document.title, "/");
  showDashboard({
    name: "",
    email: loginSuccessEmail,
    firstName: "",
    lastName: "",
    jobTitle: "",
    timezone: ""
  }, false, false);
  updateProfileNameDisplay("", loginSuccessEmail);
  showToast("You’re signed in with Google.");
  loadGoogleProfileQuietly(loginSuccessEmail);
}

function setBusy(form, busy, pendingText) {
  const button = form.querySelector('button[type="submit"]');
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.querySelector("span")?.textContent || button.textContent.trim();
    const text = button.querySelector("span");
    if (text) text.textContent = pendingText;
    button.disabled = true;
  } else {
    const text = button.querySelector("span");
    if (text && button.dataset.originalText) text.textContent = button.dataset.originalText;
    button.disabled = false;
  }
}

function setSignupLoginMode(enabled, email = "") {
  signupLoginMode = enabled;
  existingSignupEmail = enabled ? email.trim().toLowerCase() : "";
  signupEmailInput.autocomplete = enabled ? "username" : "email";
  signupExistingMessage.classList.toggle("hidden", !enabled);
  signupSubmitLabel.textContent = enabled ? "Login" : "Create your account";
  signupPasswordInput.autocomplete = enabled ? "current-password" : "new-password";
}

function splitProfileName(name = "") {
  const [firstName = "", ...lastNameParts] = name.trim().split(/\s+/);
  return { firstName, lastName: lastNameParts.join(" ") };
}

function updateProfileNameDisplay(name, avatarName = name) {
  const { firstName } = splitProfileName(name);
  const { firstName: avatarFirstName } = splitProfileName(avatarName);
  const initial = avatarFirstName.charAt(0).toUpperCase() || "N";
  document.querySelector("#profile-name").textContent = firstName || "there";
  document.querySelector("#profile-avatar").firstChild.textContent = initial;
  document.querySelector("#top-avatar").textContent = initial;
  document.querySelector(".profile-picture-placeholder").textContent = initial;
}

function isExistingEmailError(error) {
  const message = String(error?.message || "");
  return /(?:email|user).{0,50}(?:already exists|already registered)/i.test(message) ||
    /(?:already exists|already registered).{0,50}(?:email|user)/i.test(message);
}

function switchAuthMode(mode) {
  const isSignup = mode === "signup";
  setSignupLoginMode(false);
  document.querySelector("#login-tab").classList.toggle("active", !isSignup);
  document.querySelector("#signup-tab").classList.toggle("active", isSignup);
  document.querySelector("#login-tab").setAttribute("aria-selected", String(!isSignup));
  document.querySelector("#signup-tab").setAttribute("aria-selected", String(isSignup));
  loginForm.classList.toggle("hidden", isSignup);
  signupForm.classList.toggle("hidden", !isSignup);
  document.querySelector(".auth-tabs").classList.remove("hidden");
  document.querySelector(".auth-divider").classList.remove("hidden");
  document.querySelector("#google-signin").classList.remove("hidden");
  document.querySelector(".auth-footnote").classList.remove("hidden");
  resetForm.classList.add("hidden");
  confirmResetForm.classList.add("hidden");
  document.querySelector("#auth-title").innerHTML = isSignup
    ? 'A fresh start<span class="accent-period">.</span>'
    : "WELCOME BACK";
  document.querySelector("#auth-subtitle").textContent = isSignup
    ? "Create your account and make this space yours."
    : "A Little More Focus. A Lot More Mindset";
}

function showResetForm() {
  loginForm.classList.add("hidden");
  signupForm.classList.add("hidden");
  document.querySelector(".auth-tabs").classList.add("hidden");
  document.querySelector(".auth-divider").classList.add("hidden");
  document.querySelector("#google-signin").classList.add("hidden");
  document.querySelector(".auth-footnote").classList.add("hidden");
  confirmResetForm.classList.add("hidden");
  resetForm.classList.remove("hidden");
  document.querySelector("#auth-title").innerHTML = 'Back in a moment<span class="accent-period">.</span>';
  document.querySelector("#auth-subtitle").textContent = "We'll help you get back into your account.";
  if (currentUser?.email) document.querySelector("#reset-email").value = currentUser.email;
}

function closeSidebar() {
  sidebar.classList.remove("is-open");
  sidebarBackdrop.classList.remove("is-visible");
  document.querySelector("#menu-button").setAttribute("aria-expanded", "false");
}

function showDashboard(user, demo = false, loadProfileImmediately = true) {
  currentUser = user;
  isDemoMode = demo;
  authScreen.classList.add("hidden");
  dashboard.classList.remove("hidden");
  const name = user.name || "there";
  const profileEmail = document.querySelector("#profile-email");
  profileEmail.textContent = user.email || "";
  profileEmail.classList.toggle("hidden", !user.email);
  updateProfileNameDisplay(name);
  const { firstName, lastName } = splitProfileName(user.name || "");
  profileFirstName.value = firstName;
  profileLastName.value = lastName;
  profileEmailInput.value = user.email || "";
  profileJobTitle.value = user.jobTitle || "";
  profileTimezone.value = user.timezone || "";
  if (demo) {
    profileJobTitle.value = "Product Designer";
    profileTimezone.value = "UTC";
    switchTab("home");
    return;
  }
  switchTab("home");
  if (loadProfileImmediately) loadProfile();
}

function switchTab(tabName) {
  const titles = {
    home: "Home",
    info: "Personal info",
    preferences: "Preferences",
    about: "About / Tech Stack",
    privacy: "Privacy"
  };
  if (!titles[tabName]) return;
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    const active = panel.id === `tab-${tabName}`;
    panel.classList.toggle("hidden", !active);
    panel.classList.toggle("active", active);
  });
  document.querySelectorAll(".nav-link[data-tab]").forEach((link) => {
    const active = link.dataset.tab === tabName;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  document.querySelector("#current-section").textContent = titles[tabName];
  closeSidebar();
}

async function loadProfile() {
  if (isDemoMode) return;
  try {
    const profile = await requestJson("/api/profile");
    currentUser = { ...currentUser, ...profile };
    profileFirstName.value = profile.firstName || "";
    profileLastName.value = profile.lastName || "";
    profileJobTitle.value = profile.jobTitle || "";
    profileTimezone.value = profile.timezone || "";
    const email = profile.email || currentUser.email || "";
    if (email) {
      currentUser.email = email;
      profileEmailInput.value = email;
      const profileEmail = document.querySelector("#profile-email");
      profileEmail.textContent = email;
      profileEmail.classList.remove("hidden");
    }
    if (profile.firstName || profile.lastName) {
      updateProfileNameDisplay([profile.firstName, profile.lastName].filter(Boolean).join(" "));
    }
    const passportResponse = await fetch("/api/profile/passport", { credentials: "same-origin" });
    if (passportResponse.ok) {
      const imageUrl = URL.createObjectURL(await passportResponse.blob());
      const preview = document.querySelector("#upload-preview");
      preview.style.backgroundImage = `url("${imageUrl}")`;
      preview.classList.remove("hidden");
      preview.dataset.objectUrl = imageUrl;
    } else if (passportResponse.status !== 404) {
      const error = await passportResponse.json().catch(() => ({}));
      throw new Error(error.message || "Could not load your profile picture.");
    }
  } catch (error) {
    if (error.status === 404) {
      profileFirstName.value = "";
      profileLastName.value = "";
      profileJobTitle.value = "";
      profileTimezone.value = "";
      return;
    }
    showToast(error.message || "Could not load your profile.", "error");
  }
}

function loadGoogleProfileQuietly(email) {
  window.setTimeout(async () => {
    try {
      const profile = await requestJson("/api/profile");
      if (
        isDemoMode ||
        currentUser?.email?.toLowerCase() !== email.toLowerCase() ||
        profile.email?.toLowerCase() !== email.toLowerCase()
      ) {
        return;
      }

      currentUser = { ...currentUser, ...profile };
      profileFirstName.value = profile.firstName || "";
      profileLastName.value = profile.lastName || "";
      profileJobTitle.value = profile.jobTitle || "";
      profileTimezone.value = profile.timezone || "";
      if (profile.firstName || profile.lastName || profile.name) {
        const displayName = profile.name || [profile.firstName, profile.lastName].filter(Boolean).join(" ");
        updateProfileNameDisplay(displayName);
      }
    } catch (error) {
      console.warn("Could not load optional Google profile details:", error);
    }
  }, 1000);
}

async function submitAuthForm(form, endpoint, payload, pendingText) {
  setBusy(form, true, pendingText);
  try {
    const user = await requestJson(endpoint, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    const dashboardUser = endpoint === "/api/signup"
      ? {
          ...user,
          name: user.name || payload.name,
          email: user.email || payload.email
        }
      : user;
    showDashboard(dashboardUser);
    showToast(endpoint === "/api/signup" ? "Your account is ready. Welcome to Northstar." : "You’re signed in. Welcome back.");
  } catch (error) {
    if (
      endpoint === "/api/signup" &&
      isExistingEmailError(error) &&
      signupEmailInput.value.trim().toLowerCase() === String(payload.email || "").trim().toLowerCase()
    ) {
      setSignupLoginMode(true, payload.email);
      return;
    }
    showToast(error.message || "Unable to connect. Please try again.", "error");
  } finally {
    setBusy(form, false);
    if (form === signupForm) {
      setSignupLoginMode(signupLoginMode, existingSignupEmail);
    }
  }
}

document.querySelector("#login-tab").addEventListener("click", () => switchAuthMode("login"));
document.querySelector("#signup-tab").addEventListener("click", () => switchAuthMode("signup"));
signupEmailInput.addEventListener("input", () => {
  if (
    signupLoginMode &&
    signupEmailInput.value.trim().toLowerCase() !== existingSignupEmail
  ) {
    setSignupLoginMode(false);
  }
});

loginForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const formData = new FormData(loginForm);
  submitAuthForm(loginForm, "/api/login", {
    email: formData.get("email"),
    password: formData.get("password"),
    rememberMe: document.querySelector("#remember-me").checked
  }, "Signing in…");
});

function isBrowserAutofilled(input) {
  for (const selector of [":autofill", ":-webkit-autofill"]) {
    try {
      if (input.matches(selector)) return true;
    } catch {
      continue;
    }
  }
  return false;
}

function scheduleAutofilledLogin() {
  window.requestAnimationFrame(() => {
    if (!autofillLoginAllowed || authScreen.classList.contains("hidden") || loginForm.classList.contains("hidden")) return;
    const autofilled = isBrowserAutofilled(loginEmailInput) && isBrowserAutofilled(loginPasswordInput);
    if (!autofilled) {
      autofillLoginSubmitted = false;
      return;
    }
    if (autofillLoginSubmitted || !loginEmailInput.value.trim() || !loginPasswordInput.value) return;
    autofillLoginSubmitted = true;
    loginForm.requestSubmit();
  });
}

async function downloadAccountData(button) {
  if (isDemoMode) {
    showToast("Data export is unavailable in the demo.", "error");
    return;
  }
  button.disabled = true;
  try {
    const data = await requestJson("/api/export-data");
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json"
    });
    const downloadUrl = URL.createObjectURL(blob);
    const downloadLink = document.createElement("a");
    downloadLink.href = downloadUrl;
    downloadLink.download = "account-data.json";
    document.body.append(downloadLink);
    downloadLink.click();
    downloadLink.remove();
    window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    showToast("Your data archive has been downloaded.");
  } catch (error) {
    showToast(error.message || "Could not download your data archive.", "error");
  } finally {
    button.disabled = false;
  }
}

function openDeleteModal(trigger) {
  deleteModalTrigger = trigger;
  deleteModal.classList.remove("hidden");
  deleteModal.setAttribute("aria-hidden", "false");
  deleteModalCancel.focus();
}

function closeDeleteModal(restoreFocus = true) {
  deleteModal.classList.add("hidden");
  deleteModal.setAttribute("aria-hidden", "true");
  if (restoreFocus && deleteModalTrigger) deleteModalTrigger.focus();
  deleteModalTrigger = null;
}

async function deleteCurrentAccount(button) {
  if (isDemoMode) {
    closeDeleteModal();
    showToast("Account deletion is unavailable in the demo.", "error");
    return;
  }
  button.disabled = true;
  button.textContent = "Deleting…";
  try {
    await requestJson("/api/delete-account", { method: "DELETE" });
    closeDeleteModal(false);
    dashboard.classList.add("hidden");
    authScreen.classList.remove("hidden");
    currentUser = null;
    isDemoMode = false;
    loginForm.reset();
    signupForm.reset();
    resetForm.reset();
    confirmResetForm.reset();
    switchAuthMode("login");
    showToast("Account deleted.");
  } catch (error) {
    showToast(error.message || "Could not delete your account.", "error");
  } finally {
    button.disabled = false;
    button.textContent = "Delete Account";
  }
}

[loginEmailInput, loginPasswordInput].forEach((input) => {
  ["focus", "input", "change"].forEach((eventName) => {
    input.addEventListener(eventName, scheduleAutofilledLogin);
  });
});

signupForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const formData = new FormData(signupForm);
  if (signupLoginMode) {
    submitAuthForm(signupForm, "/api/login", {
      email: formData.get("email"),
      password: formData.get("password"),
      rememberMe: false
    }, "Signing in…");
    return;
  }
  const email = formData.get("email");
  submitAuthForm(signupForm, "/api/signup", {
    name: "User",
    email,
    matric: email,
    password: formData.get("password")
  }, "Creating account…");
});

document.querySelectorAll("[data-password-toggle]").forEach((checkbox) => {
  checkbox.addEventListener("change", () => {
    const password = document.getElementById(checkbox.dataset.passwordToggle);
    password.type = checkbox.checked ? "text" : "password";
  });
});

document.querySelector("#forgot-password").addEventListener("click", showResetForm);
document.querySelector("#back-to-login").addEventListener("click", () => switchAuthMode("login"));
document.querySelector("#back-to-login-from-code").addEventListener("click", () => switchAuthMode("login"));
resetForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isDemoMode) {
    showToast("Password reset is unavailable in the demo.", "error");
    return;
  }
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 15000);
  setBusy(resetForm, true, "Sending code…");
  try {
    const data = await requestJson("/api/password-reset/request", {
      method: "POST",
      signal: controller.signal,
      body: JSON.stringify({ email: new FormData(resetForm).get("email") })
    });
    const email = new FormData(resetForm).get("email");
    document.querySelector("#reset-confirm-email").value = email;
    document.querySelector("#reset-copy").textContent = "If an account exists for this email, a reset code has been sent.";
    resetForm.classList.add("hidden");
    confirmResetForm.classList.remove("hidden");
    document.querySelector("#reset-code").focus();
    showToast(data.message || "If an account exists for this email, a reset code has been sent.");
  } catch (error) {
    showToast(
      controller.signal.aborted
        ? "Request timed out. Please try again."
        : error.message || "Unable to send a reset code.",
      "error"
    );
  } finally {
    window.clearTimeout(timeoutId);
    setBusy(resetForm, false);
  }
});
confirmResetForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isDemoMode) {
    showToast("Password reset is unavailable in the demo.", "error");
    return;
  }
  setBusy(confirmResetForm, true, "Resetting password…");
  try {
    const formData = new FormData(confirmResetForm);
    const data = await requestJson("/api/password-reset/confirm", {
      method: "POST",
      body: JSON.stringify({
        email: formData.get("email"),
        code: formData.get("code"),
        password: formData.get("password")
      })
    });
    resetForm.reset();
    confirmResetForm.reset();
    document.querySelector("#reset-copy").textContent = "Enter your account email and we’ll send you a 6-digit reset code.";
    switchAuthMode("login");
    showToast(data.message || "Password reset successfully. You can now log in.");
  } catch (error) {
    showToast(error.message || "Unable to reset your password.", "error");
  } finally {
    setBusy(confirmResetForm, false);
  }
});

document.querySelector("#view-demo").addEventListener("click", () => {
  showDashboard({
    name: "Demo User",
    email: "demo@risenlogins.com",
    firstName: "Demo",
    lastName: "User",
    jobTitle: "Product Designer",
    timezone: "UTC"
  }, true);
  showToast("You’re viewing the live demo.");
});

document.querySelectorAll("[data-tab]").forEach((link) => {
  link.addEventListener("click", () => switchTab(link.dataset.tab));
});
document.querySelectorAll("[data-tab-link]").forEach((link) => {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    switchTab(link.dataset.tabLink);
  });
});

document.querySelector("#menu-button").addEventListener("click", () => {
  const isOpen = sidebar.classList.toggle("is-open");
  sidebarBackdrop.classList.toggle("is-visible", isOpen);
  document.querySelector("#menu-button").setAttribute("aria-expanded", String(isOpen));
});
sidebarBackdrop.addEventListener("click", closeSidebar);
document.addEventListener("keydown", (event) => {
  if (deleteModal.classList.contains("hidden")) {
    if (event.key === "Escape") closeSidebar();
    return;
  }
  if (event.key === "Escape") {
    closeDeleteModal();
    return;
  }
  if (event.key === "Tab") {
    const focusable = [deleteModalCancel, deleteModalConfirm];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});
deleteModalCancel.addEventListener("click", closeDeleteModal);
deleteModal.addEventListener("click", (event) => {
  if (event.target.matches("[data-delete-modal-dismiss]")) closeDeleteModal();
});
deleteModalConfirm.addEventListener("click", () => {
  void deleteCurrentAccount(deleteModalConfirm);
});

document.querySelectorAll("[data-action]").forEach((button) => {
  button.addEventListener("click", () => {
    switch (button.dataset.action) {
      case "edit-profile":
        switchTab("info");
        profileFirstName.focus();
        break;
      case "change-password":
        if (isDemoMode) {
          showToast("Password changes are unavailable in the demo.", "error");
          break;
        }
        showResetForm();
        authScreen.classList.remove("hidden");
        dashboard.classList.add("hidden");
        if (currentUser?.email) document.querySelector("#reset-email").value = currentUser.email;
        break;
      case "manage-devices":
        showToast("Device management isn’t available from this account yet.", "error");
        break;
      case "request-data-archive":
        void downloadAccountData(button);
        break;
      case "delete-account":
        openDeleteModal(button);
        break;
      default:
        showToast("That action isn’t available yet.", "error");
    }
  });
});

document.querySelector("#view-live-demo").addEventListener("click", () => {
  showToast("The live demo link has not been configured yet.", "error");
});

document.querySelector("#logout-button").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (isDemoMode) {
    dashboard.classList.add("hidden");
    authScreen.classList.remove("hidden");
    currentUser = null;
    isDemoMode = false;
    switchAuthMode("login");
    showToast("Exited the demo.");
    return;
  }
  button.disabled = true;
  autofillLoginAllowed = true;
  autofillLoginSubmitted = false;
  let logoutError = null;
  try {
    await requestJson("/api/logout", { method: "POST" });
  } catch (error) {
    logoutError = error;
  } finally {
    dashboard.classList.add("hidden");
    authScreen.classList.remove("hidden");
    currentUser = null;
    loginForm.reset();
    signupForm.reset();
    resetForm.reset();
    confirmResetForm.reset();
    switchAuthMode("login");
    button.disabled = false;
    if (logoutError) {
      showToast(logoutError.message || "Could not end your session.", "error");
    } else {
      showToast("Logged out.");
    }
  }
});

document.querySelector("#profile-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  try {
    if (profileEmailInput.value.trim().toLowerCase() !== (currentUser.email || "").toLowerCase()) {
      showToast("Email changes require verification and cannot be changed from this form.", "error");
      return;
    }
    const name = [profileFirstName.value.trim(), profileLastName.value.trim()]
      .filter(Boolean)
      .join(" ");
    const body = {
      firstName: profileFirstName.value.trim(),
      lastName: profileLastName.value.trim(),
      jobTitle: profileJobTitle.value.trim(),
      timezone: profileTimezone.value
    };
    if (isDemoMode) {
      currentUser = { ...currentUser, ...body, name };
      updateProfileNameDisplay(name);
      showToast("Profile updated in this demo.", "success");
      return;
    }
    const profile = await requestJson("/api/profile", {
      method: "POST",
      body: JSON.stringify(body)
    });
    currentUser = { ...currentUser, ...profile };
    updateProfileNameDisplay(profile.name || name);
    profileFirstName.value = profile.firstName || "";
    profileLastName.value = profile.lastName || "";
    profileJobTitle.value = profile.jobTitle || "";
    profileTimezone.value = profile.timezone || "";

    const file = document.querySelector("#passport-file").files[0];
    if (file) {
      if (file.size > 10 * 1024 * 1024) throw new Error("Profile pictures must be 10 MB or smaller.");
      const uploadResponse = await fetch("/api/profile/passport", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": file.type },
        body: file
      });
      let uploadData = {};
      try {
        uploadData = await uploadResponse.json();
      } catch {
        throw new Error("The server returned an unreadable profile picture upload response.");
      }
      if (!uploadResponse.ok) throw new Error(uploadData.message || "Could not upload your profile picture.");
      const preview = document.querySelector("#upload-preview");
      if (preview.dataset.objectUrl) URL.revokeObjectURL(preview.dataset.objectUrl);
      const objectUrl = URL.createObjectURL(file);
      preview.style.backgroundImage = `url("${objectUrl}")`;
      preview.dataset.objectUrl = objectUrl;
      preview.classList.remove("hidden");
      document.querySelector("#passport-file").value = "";
      document.querySelector("#upload-file-name").textContent = file.name;
    }
    showToast("Profile updated successfully!", "success");
  } catch (error) {
    showToast(error.message || "Could not save your profile.", "error");
  } finally {
    submitButton.disabled = false;
  }
});

const passportInput = document.querySelector("#passport-file");
const uploadBox = document.querySelector("#upload-box");
passportInput.addEventListener("change", () => {
  const file = passportInput.files[0];
  document.querySelector("#upload-file-name").textContent = file ? file.name : "";
});
["dragenter", "dragover"].forEach((eventName) => {
  uploadBox.addEventListener(eventName, (event) => {
    event.preventDefault();
    uploadBox.classList.add("dragging");
  });
});
["dragleave", "drop"].forEach((eventName) => {
  uploadBox.addEventListener(eventName, (event) => {
    event.preventDefault();
    uploadBox.classList.remove("dragging");
  });
});
uploadBox.addEventListener("drop", (event) => {
  const [file] = event.dataTransfer.files;
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    showToast("Choose a valid image file for your profile picture.", "error");
    return;
  }
  const transfer = new DataTransfer();
  transfer.items.add(file);
  passportInput.files = transfer.files;
  document.querySelector("#upload-file-name").textContent = file.name;
});