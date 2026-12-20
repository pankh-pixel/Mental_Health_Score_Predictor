const API_URL = "https://mental-health-score-predictor-us01.onrender.com/predict";
const MAX_SCORE = 10; // assumed scale of the model's output; adjust if yours differs
const CIRCUMFERENCE = 2 * Math.PI * 52;

const form = document.getElementById("predict-form");
const submitBtn = document.getElementById("submit-btn");
const formError = document.getElementById("form-error");
const states = ["idle", "loading", "result", "error"].reduce((acc, name) => {
  acc[name] = document.getElementById(`state-${name}`);
  return acc;
}, {});

const INT_FIELDS = ["age", "daily_unlocks"];
const FLOAT_FIELDS = ["avg_daily_usage_hours", "study_hours", "physical_activity_hours", "sleep_hours_per_night"];
const TEXT_FIELDS = ["gender", "country", "academic_level", "most_used_platform", "purpose_of_use", "stress_level"];

// Mirrors the Pydantic constraints in the backend
const LIMITS = {
  age: [10, 100],
  avg_daily_usage_hours: [0, 24],
  daily_unlocks: [0, Infinity],
  study_hours: [0, 24],
  physical_activity_hours: [0, 24],
  sleep_hours_per_night: [0, 24],
};

function showState(name) {
  Object.entries(states).forEach(([key, el]) => { el.hidden = key !== name; });
}

function setFieldError(name, message) {
  const slot = form.querySelector(`[data-err="${name}"]`);
  if (!slot) return false;
  slot.textContent = message;
  const field = slot.closest(".field");
  if (field) field.classList.toggle("invalid", Boolean(message));
  return true;
}

function clearErrors() {
  form.querySelectorAll("[data-err]").forEach((el) => setFieldError(el.dataset.err, ""));
  formError.hidden = true;
  formError.textContent = "";
}

function readForm() {
  const data = new FormData(form);
  const payload = {};
  INT_FIELDS.forEach((k) => { const v = String(data.get(k) ?? "").trim(); payload[k] = v === "" ? null : Number(v); });
  FLOAT_FIELDS.forEach((k) => { const v = String(data.get(k) ?? "").trim(); payload[k] = v === "" ? null : Number(v); });
  TEXT_FIELDS.forEach((k) => { payload[k] = String(data.get(k) ?? "").trim(); });
  return payload;
}

function validate(payload) {
  const errors = {};
  const numeric = [...INT_FIELDS, ...FLOAT_FIELDS];

  numeric.forEach((key) => {
    const value = payload[key];
    const [min, max] = LIMITS[key];
    if (value === null || Number.isNaN(value)) errors[key] = "Enter a number.";
    else if (INT_FIELDS.includes(key) && !Number.isInteger(value)) errors[key] = "Use a whole number.";
    else if (value < min) errors[key] = `Must be ${min} or more.`;
    else if (value > max) errors[key] = `Must be ${max} or less.`;
  });

  TEXT_FIELDS.forEach((key) => {
    if (!payload[key]) errors[key] = key === "country" ? "Enter a country." : "Choose an option.";
  });

  return errors;
}

// Turn a FastAPI 422 response into per-field messages
function applyServerErrors(detail) {
  const leftovers = [];
  if (!Array.isArray(detail)) return [typeof detail === "string" ? detail : "The server rejected the request."];

  detail.forEach((item) => {
    const field = Array.isArray(item.loc) ? item.loc[item.loc.length - 1] : null;
    const message = item.msg || "Invalid value.";
    if (!field || !setFieldError(field, message)) leftovers.push(`${field ?? "Request"}: ${message}`);
  });
  return leftovers;
}

function describeScore(score) {
  const ratio = score / MAX_SCORE;
  if (ratio >= 0.75) return ["Strong mental health score", "The model estimates a healthy outlook based on these habits.", "#1f7a8c"];
  if (ratio >= 0.55) return ["Moderate mental health score", "The model sees a mix of protective and risk factors in these habits.", "#e9a23b"];
  return ["Lower mental health score", "The model sees several risk factors in these habits. Sleep, activity and screen time are good places to look.", "#b3321f"];
}

function showResult(score) {
  const [title, text, color] = describeScore(score);
  const arc = document.getElementById("ring-arc");
  const valueEl = document.getElementById("score-value");

  document.getElementById("score-band").textContent = title;
  document.getElementById("score-text").textContent = text;
  arc.style.stroke = color;
  arc.style.strokeDashoffset = CIRCUMFERENCE;
  valueEl.textContent = "0.00";
  showState("result");

  const fraction = Math.min(Math.max(score / MAX_SCORE, 0), 1);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    arc.style.strokeDashoffset = CIRCUMFERENCE * (1 - fraction);
  }));

  // Count up the number
  const start = performance.now();
  const duration = 1100;
  (function tick(now) {
    const t = Math.min((now - start) / duration, 1);
    valueEl.textContent = (score * (1 - Math.pow(1 - t, 3))).toFixed(2);
    if (t < 1) requestAnimationFrame(tick);
  })(start);
}

function showError(title, text) {
  document.getElementById("error-title").textContent = title;
  document.getElementById("error-text").textContent = text;
  showState("error");
}

function setLoading(isLoading) {
  submitBtn.disabled = isLoading;
  submitBtn.textContent = isLoading ? "Predicting…" : "Predict score";
  if (isLoading) showState("loading");
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearErrors();

  const payload = readForm();
  const errors = validate(payload);
  if (Object.keys(errors).length) {
    Object.entries(errors).forEach(([k, m]) => setFieldError(k, m));
    formError.textContent = "Fix the highlighted fields and try again.";
    formError.hidden = false;
    form.querySelector(".invalid input, .invalid select")?.focus();
    return;
  }

  setLoading(true);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);

  try {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    let body = null;
    try { body = await response.json(); } catch { /* non-JSON body */ }

    if (response.status === 422) {
      const leftovers = applyServerErrors(body?.detail);
      formError.textContent = leftovers.length ? leftovers.join(" ") : "Fix the highlighted fields and try again.";
      formError.hidden = false;
      showState("idle");
      return;
    }
    if (!response.ok) {
      showError(`Server error (${response.status})`, "The backend couldn't process this request. Check the uvicorn terminal for details.");
      return;
    }

    const score = Number(body?.predicted_mental_health_score);
    if (!Number.isFinite(score)) {
      showError("Unexpected response", "The API replied without a predicted score.");
      return;
    }
    showResult(score);
  } catch (err) {
    if (err.name === "AbortError") {
      showError("Request timed out", "The API took too long to respond. Try again in a moment.");
    } else {
      showError("Can't reach the API", `Make sure the backend is running at ${API_URL.replace("/predict", "")} (uvicorn main:app --reload).`);
    }
  } finally {
    clearTimeout(timeout);
    setLoading(false);
  }
});

form.addEventListener("reset", () => {
  clearErrors();
  showState("idle");
});

document.getElementById("retry-btn").addEventListener("click", () => showState("idle"));

// Clear a field's error as soon as the person edits it
form.addEventListener("input", (event) => {
  const name = event.target.name;
  if (name) setFieldError(name, "");
});
