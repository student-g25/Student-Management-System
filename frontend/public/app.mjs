import { icon } from "./icons.mjs";
import { SEMESTERS, makeBackup, makeCsv, readBackup } from "./students.mjs";
import { request } from "./api.mjs";

const $ = (id) => document.getElementById(id);
const labels = { overview: "Overview", students: "Students", departments: "Departments", backups: "Data & backups" };
const pageSize = 6;
const search = $("search");
const departmentFilter = $("department-filter");
const semesterFilter = $("semester-filter");
const form = $("student-form");
const studentDialog = $("student-dialog");
const detailsDialog = $("details-dialog");
const confirmDialog = $("confirm-dialog");
let students = [];
let searchState;
let storageError;
let loadNumber = 0;
let page = 1;
let departmentFromNav;
let studentBeingEdited;
let confirmation;
let menu;
let menuTrigger;
let toastTimer;

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const glyph = (name) => '<span data-icon="' + name + '">' + icon(name) + "</span>";
const plural = (count, word) => count + " " + word + (count === 1 ? "" : "s");
const records = () => students;
const findStudent = (id) => students.find((student) => student.id === id);

function toast(message, error = false) {
  clearTimeout(toastTimer);
  $("toast-text").textContent = message;
  $("toast-icon").innerHTML = icon(error ? "alert" : "check");
  $("toast").classList.toggle("error", error);
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, error ? 8500 : 4200);
}

function showSignIn(message = "Sign in to manage student records.") {
  loadNumber++;
  closeMenu();
  setNavigation(false);
  [studentDialog, detailsDialog, confirmDialog].forEach((dialog) => { if (dialog.open) dialog.close(); });
  students = [];
  storageError = undefined;
  render();
  $("toast").hidden = true;
  $("sidebar").hidden = true;
  $("workspace-shell").hidden = true;
  $("sign-in-panel").hidden = false;
  $("session-message").textContent = message;
  $("sign-in-form").hidden = false;
  $("sign-in-form").reset();
  $("sign-in-error").hidden = true;
  $("sign-in-form").elements.namedItem("password").focus();
}

function handleApiError(error, report = true) {
  if (error.status === 401) {
    showSignIn("Your session expired. Sign in again to continue.");
  } else if (report) {
    toast(error.message, true);
  }
}

async function refreshDirectory() {
  const load = ++loadNumber;
  $("refresh-directory").disabled = true;
  try {
    const data = await request("students");
    if (load !== loadNumber) return;
    students = data.students;
    storageError = undefined;
    render();
  } catch (error) {
    if (load !== loadNumber) return;
    storageError = error.message;
    render();
    handleApiError(error);
  } finally {
    if (load === loadNumber) $("refresh-directory").disabled = false;
  }
}

function showWorkspace() {
  $("sign-in-panel").hidden = true;
  $("sidebar").hidden = false;
  $("workspace-shell").hidden = false;
  resetFilters();
  route();
  void refreshDirectory();
}

async function restoreSession() {
  try {
    const { authenticated } = await request("session");
    if (authenticated) showWorkspace();
    else showSignIn();
  } catch (error) {
    showSignIn(error.message);
  }
}

function groupedDepartments(list) {
  const groups = new Map();
  for (const { department } of list) {
    groups.set(department, (groups.get(department) ?? 0) + 1);
  }
  return [...groups].sort(([first], [second]) => first.localeCompare(second));
}

function syncSearch(list) {
  const query = search.value.trim();
  if (searchState?.query === query && searchState.list === list) return;
  clearTimeout(searchState?.timer);
  searchState = undefined;
  if (!query || !list.length) return;

  const state = { query, list, ids: undefined, error: undefined };
  searchState = state;
  state.timer = setTimeout(async () => {
    try {
      const result = await request("search", { method: "POST", payload: { query } });
      if (searchState !== state) return;
      state.ids = new Set(result.ids);
    } catch (error) {
      if (searchState !== state) return;
      state.error = error.message;
      if (error.status === 401) return handleApiError(error);
    }
    renderTable();
  }, 150);
}

function currentResults(list) {
  const department = departmentFilter.value;
  const semester = semesterFilter.value;
  return list.filter((student) =>
    (!department || student.department === department) &&
    (!semester || String(student.semester) === semester) &&
    (!searchState || searchState.ids?.has(student.id))
  );
}

function syncDepartments(groups) {
  const previous = departmentFilter.value;
  const choices = groups.map(([name]) => "<option>" + escapeHtml(name) + "</option>").join("");
  departmentFilter.innerHTML = '<option value="">All departments</option>' + choices;
  departmentFilter.value = groups.some(([name]) => name === previous) ? previous : "";
  $("department-options").innerHTML = choices;
}

function renderStats(list, departments) {
  const items = [
    ["Total students", list.length, "users", "mint"],
    ["Departments", departments.length, "building", "lilac"],
    ["Active students", list.filter((student) => student.status === "Active").length, "active", "amber"],
    ["Semesters", new Set(list.map((student) => student.semester)).size, "layers", "sky"],
  ];
  const cards = items.map(([label, count, symbol, color]) =>
    '<article class="stat-card"><span class="stat-icon ' + color + '" data-icon="' + symbol + '">' + icon(symbol) +
    '</span><div><p class="stat-label">' + label + '</p><p class="stat-number">' + count + '</p></div></article>'
  ).join("");
  document.querySelectorAll("[data-stats]").forEach((target) => { target.innerHTML = cards; });
}

function renderOverview(list) {
  const counts = SEMESTERS.map((semester) => list.filter((student) => student.semester === semester).length);
  const max = Math.max(1, ...counts);
  $("enrollment").innerHTML = counts.map((count, index) =>
    '<div class="enrollment-row"><span>Semester ' + (index + 1) + '</span><div class="bar-track" aria-hidden="true"><span style="width:' +
    (count / max * 100) + '%"></span></div><strong>' + count + '</strong></div>'
  ).join("");
}

function renderDepartments(groups) {
  $("department-grid").innerHTML = groups.length ? groups.map(([name, count]) =>
    '<button class="surface content-card department-button" type="button" data-department="' + escapeHtml(name) +
    '"><span class="stat-icon mint" data-icon="building">' + icon("building") + '</span><h2>' + escapeHtml(name) +
    '</h2><p>' + plural(count, "student") + '</p></button>'
  ).join("") : '<div class="surface content-card"><h2>No departments yet</h2><p>Departments appear here when you add a student record.</p><a class="button primary" href="#students">View directory</a></div>';
}

function renderPagination(total) {
  const pages = [...new Set([1, total, page - 1, page, page + 1])].filter((number) => number > 0 && number <= total).sort((a, b) => a - b);
  const numericButtons = pages.map((number, index) => {
    const ellipsis = index > 0 && (number - pages[index - 1]) > 1 ? '<span class="ellipsis" aria-hidden="true">…</span>' : "";
    const current = number === page ? ' aria-current="page"' : "";
    return ellipsis + '<button type="button" class="page-button" data-page="' + number + '" aria-label="Page ' + number + '"' + current + '>' + number + "</button>";
  }).join("");
  const step = (label, next, disabled, symbol) =>
    '<button type="button" class="page-button" data-page="' + next + '" aria-label="' + label + '"' +
    (disabled ? " disabled" : "") + ">" + glyph(symbol) + "</button>";
  $("pagination").innerHTML = total > 1 ? step("Previous page", page - 1, page === 1, "chevron-left") +
    numericButtons + step("Next page", page + 1, page === total, "chevron-right") : "";
}

function row(student) {
  const { id, name, email, department, semester, status } = student;
  const initialParts = name.split(/\s+/).filter(Boolean);
  const initials = (Array.from(initialParts[0])[0] + (initialParts.length > 1 ? Array.from(initialParts.at(-1))[0] : "")).toUpperCase();
  const color = Array.from(id + name).reduce((sum, letter) => sum + letter.codePointAt(0), 0) % 6;
  const escapedId = escapeHtml(id);
  return '<tr><td><button type="button" class="student-cell" data-details="' + escapedId +
    '"><span class="avatar avatar-' + color + '" aria-hidden="true">' + escapeHtml(initials) +
    '</span><span class="student-text"><strong>' + escapeHtml(name) + '</strong>' +
    (email ? "<small>" + escapeHtml(email) + "</small>" : "") + '</span></button></td><td class="student-id">' +
    escapedId + '</td><td>' + escapeHtml(department) + '</td><td>Semester ' + semester +
    '</td><td><span class="status status-' + status.toLowerCase().replaceAll(" ", "-") + '">' + status +
    '</span></td><td class="row-actions-cell"><button type="button" class="icon-button" data-actions="' + escapedId +
    '" aria-label="Actions for ' + escapeHtml(name) + '" aria-expanded="false">' + glyph("more") + '</button></td></tr>';
}

function renderTable(list = records()) {
  closeMenu();
  syncSearch(list);
  const results = currentResults(list);
  const searching = searchState && !searchState.ids && !searchState.error;
  const total = Math.max(1, Math.ceil(results.length / pageSize));
  page = Math.min(page, total);
  const start = (page - 1) * pageSize;
  $("student-rows").innerHTML = results.slice(start, start + pageSize).map(row).join("");
  $("record-badge").textContent = plural(list.length, "record");
  $("record-range").textContent = results.length
    ? "Showing " + (start + 1) + "–" + Math.min(start + pageSize, results.length) + " of " + plural(results.length, "student")
    : searching ? "Searching…" : "Showing 0 students";
  $("empty-state").hidden = results.length > 0;
  $("export-csv").disabled = results.length === 0;
  const hasFilters = Boolean(search.value || departmentFilter.value || semesterFilter.value);
  $("empty-title").textContent = searching ? "Searching…" : searchState?.error ? "Search unavailable" : storageError ? "Student records unavailable" : hasFilters ? "No matching students" : "No students yet";
  $("empty-text").textContent = searching ? "" : searchState?.error ?? storageError ?? (hasFilters ? "Try another search or clear the filters." : "Add a student to start your directory.");
  $("empty-action").textContent = hasFilters ? "Clear filters" : "Add student";
  $("empty-action").hidden = Boolean(storageError || searching);
  renderPagination(total);
}

function render() {
  const list = records();
  const departments = groupedDepartments(list);
  syncDepartments(departments);
  renderStats(list, departments);
  renderTable(list);
  renderOverview(list);
  renderDepartments(departments);
}

function resetFilters() {
  search.value = "";
  departmentFilter.value = "";
  semesterFilter.value = "";
  page = 1;
}

function setNavigation(open) {
  document.body.classList.toggle("nav-open", open);
  $("nav-overlay").hidden = !open;
  $("mobile-toggle").setAttribute("aria-expanded", String(open));
}

function route() {
  const hash = location.hash.slice(1);
  const view = Object.hasOwn(labels, hash) ? hash : "students";
  if (!Object.hasOwn(labels, hash)) history.replaceState(null, "", "#students");
  for (const key of Object.keys(labels)) {
    $(key + "-panel").hidden = view !== key;
    const link = document.querySelector('[data-view="' + key + '"]');
    if (key === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  $("current-view").textContent = labels[view];
  document.title = labels[view] + " · CampusDesk";
  if (view === "students" && departmentFromNav) {
    resetFilters();
    departmentFilter.value = departmentFromNav;
    departmentFromNav = undefined;
    renderTable();
  }
  closeMenu();
  setNavigation(false);
  window.scrollTo(0, 0);
}

function closeMenu(restoreFocus = false) {
  if (!menu) return;
  menu.remove();
  menuTrigger.setAttribute("aria-expanded", "false");
  if (restoreFocus) menuTrigger.focus();
  menu = undefined;
  menuTrigger = undefined;
}

function openMenu(trigger) {
  const alreadyOpen = menuTrigger === trigger;
  closeMenu();
  if (alreadyOpen) return;
  const bounds = trigger.getBoundingClientRect();
  menuTrigger = trigger;
  trigger.setAttribute("aria-expanded", "true");
  const choices = [
    ["eye", "View details", showDetails],
    ["edit", "Edit student", showForm],
    ["trash", "Delete student", askDelete],
  ];
  menu = document.createElement("div");
  menu.className = "action-menu";
  menu.setAttribute("aria-label", "Student actions");
  for (const [symbol, label, action] of choices) {
    const button = document.createElement("button");
    button.type = "button";
    button.innerHTML = glyph(symbol) + label;
    if (symbol === "trash") button.className = "delete-action";
    button.addEventListener("click", () => {
      closeMenu(true);
      action(trigger.dataset.actions);
    });
    menu.append(button);
  }
  document.body.append(menu);
  const top = bounds.bottom + menu.offsetHeight + 6 < window.innerHeight ? bounds.bottom + 4 : bounds.top - menu.offsetHeight - 4;
  menu.style.left = Math.max(6, bounds.right - menu.offsetWidth) + "px";
  menu.style.top = Math.max(6, top) + "px";
  menu.querySelector("button").focus();
}

function showForm(id) {
  const student = id ? findStudent(id) : undefined;
  if (id && !student) return;
  studentBeingEdited = student;
  form.reset();
  $("form-error").hidden = true;
  $("student-dialog-title").textContent = student ? "Edit student" : "Add student";
  $("student-dialog-subtitle").textContent = student ? "Update the details for " + student.name + "." : "Enter the student’s enrollment and contact details.";
  $("save-student").textContent = student ? "Save changes" : "Add student";
  if (student) {
    for (const [key, value] of Object.entries(student)) {
      const field = form.elements.namedItem(key);
      if (field) field.value = value;
    }
  }
  studentDialog.showModal();
  form.elements.namedItem("name").focus();
}

function showDetails(id) {
  const student = findStudent(id);
  if (!student) return;
  $("details-subtitle").textContent = student.name;
  const fields = [
    ["Full name", student.name], ["Student ID", student.id],
    ["Department", student.department], ["Semester", "Semester " + student.semester],
    ["Email", student.email], ["Phone", student.phone], ["Enrollment status", student.status], ["Address", student.address],
  ];
  $("detail-fields").innerHTML = fields.map(([label, value]) =>
    "<div><dt>" + label + "</dt><dd>" + (value ? escapeHtml(value) : "—") + "</dd></div>"
  ).join("");
  $("details-edit").onclick = () => { detailsDialog.close(); showForm(id); };
  $("details-delete").onclick = () => { detailsDialog.close(); askDelete(id); };
  detailsDialog.showModal();
}

function askConfirm(title, message, buttonText, danger, action) {
  $("confirm-title").textContent = title;
  $("confirm-message").textContent = message;
  $("confirm-action").textContent = buttonText;
  $("confirm-action").className = "button " + (danger ? "danger" : "primary");
  confirmation = action;
  confirmDialog.showModal();
}

function askDelete(id) {
  const student = findStudent(id);
  if (!student) return;
  askConfirm("Delete student?", student.name + " (" + student.id + ") will be removed from the directory.", "Delete student", true, async () => {
    await request("students", { method: "DELETE", params: { id, revision: student.revision } });
    students = students.filter((record) => record.id !== id);
    render();
    search.focus();
    toast("Student deleted.");
    void refreshDirectory();
  });
}

function download(content, type, filename) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function today() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

function exportCsv(list) {
  download(makeCsv(list), "text/csv;charset=utf-8", "campusdesk-students-" + today() + ".csv");
  toast("CSV downloaded.");
}

document.querySelectorAll("[data-icon]").forEach((target) => { target.innerHTML = icon(target.dataset.icon); });
const date = $("current-date");
date.dateTime = today();
date.textContent = new Intl.DateTimeFormat("en", {
  timeZone: "Asia/Kolkata", month: "short", day: "numeric", year: "numeric",
}).format(new Date());
const semesterOptions = SEMESTERS.map((value) => '<option value="' + value + '">Semester ' + value + "</option>").join("");
semesterFilter.insertAdjacentHTML("beforeend", semesterOptions);
form.elements.namedItem("semester").insertAdjacentHTML("beforeend", semesterOptions);

render();
void restoreSession();

window.addEventListener("hashchange", route);
window.addEventListener("scroll", () => closeMenu(), { passive: true, capture: true });
window.addEventListener("resize", () => { closeMenu(); setNavigation(false); });
document.addEventListener("click", (event) => {
  const target = event.target;
  if (menu && !menu.contains(target) && !menuTrigger.contains(target)) closeMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu) closeMenu(true);
  else if (event.key === "Escape" && document.body.classList.contains("nav-open")) {
    setNavigation(false);
    $("mobile-toggle").focus();
  }
});

$("mobile-toggle").addEventListener("click", () => {
  const open = $("mobile-toggle").getAttribute("aria-expanded") === "false";
  setNavigation(open);
  if (open) document.querySelector(".navigation [aria-current]").focus();
});
$("nav-overlay").addEventListener("click", () => { setNavigation(false); $("mobile-toggle").focus(); });
document.querySelectorAll(".sidebar a").forEach((link) => link.addEventListener("click", () => setNavigation(false)));
document.querySelectorAll("[data-add]").forEach((button) => button.addEventListener("click", () => showForm()));
document.querySelectorAll("[data-close]").forEach((button) => {
  button.addEventListener("click", () => $(button.dataset.close).close());
});
$("toast-close").addEventListener("click", () => { $("toast").hidden = true; });

for (const [field, event] of [[search, "input"], [departmentFilter, "change"], [semesterFilter, "change"]]) {
  field.addEventListener(event, () => { page = 1; renderTable(); });
}
$("pagination").addEventListener("click", (event) => {
  const button = event.target.closest("[data-page]");
  if (!button) return;
  page = Number(button.dataset.page);
  renderTable();
  $("pagination").querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
});
$("empty-action").addEventListener("click", () => {
  if (search.value || departmentFilter.value || semesterFilter.value) {
    resetFilters();
    renderTable();
    search.focus();
  } else showForm();
});
$("student-rows").addEventListener("click", (event) => {
  const details = event.target.closest("[data-details]");
  const actions = event.target.closest("[data-actions]");
  if (details) showDetails(details.dataset.details);
  if (actions) openMenu(actions);
});
$("department-grid").addEventListener("click", (event) => {
  const target = event.target.closest("[data-department]");
  if (!target) return;
  departmentFromNav = target.dataset.department;
  location.hash = "students";
});

$("sign-in-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const login = event.currentTarget;
  const button = login.querySelector("button");
  const error = $("sign-in-error");
  if (button.disabled) return;
  button.disabled = true;
  error.hidden = true;
  try {
    await request("session", { method: "POST", payload: { password: login.elements.namedItem("password").value } });
    login.reset();
    showWorkspace();
  } catch (exception) {
    error.textContent = exception.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
});
$("sign-out").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await request("session", { method: "DELETE" });
    showSignIn();
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.disabled = false;
  }
});
$("refresh-directory").addEventListener("click", refreshDirectory);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = $("form-error");
  const button = $("save-student");
  if (button.disabled) return;
  button.disabled = true;
  error.hidden = true;
  const previous = studentBeingEdited;
  const submitted = Object.fromEntries(new FormData(form));
  try {
    const payload = { student: submitted, ...(previous && { id: previous.id, revision: previous.revision }) };
    const { student } = await request("students", { method: previous ? "PATCH" : "POST", payload });
    studentDialog.close();
    if (previous) {
      students = students.map((record) => record.id === previous.id ? student : record);
    } else {
      students = [student, ...students];
      resetFilters();
    }
    render();
    const updatedButton = [...$("student-rows").querySelectorAll("[data-details]")].find((entry) => entry.dataset.details === student.id);
    (updatedButton ?? search).focus({ preventScroll: true });
    toast(previous ? "Student details updated." : "Student added.");
    void refreshDirectory();
  } catch (exception) {
    handleApiError(exception, false);
    error.textContent = exception.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
});
$("confirm-action").addEventListener("click", async () => {
  const button = $("confirm-action");
  if (button.disabled) return;
  button.disabled = true;
  try {
    await confirmation();
    confirmDialog.close();
  } catch (error) {
    confirmDialog.close();
    handleApiError(error);
  } finally {
    button.disabled = false;
  }
});

$("export-csv").addEventListener("click", () => exportCsv(currentResults(records())));
$("export-all-csv").addEventListener("click", () => exportCsv(records()));
$("export-json").addEventListener("click", () => {
  download(makeBackup(records()), "application/json", "campusdesk-backup-" + today() + ".json");
  toast("JSON backup downloaded.");
});
$("import-button").addEventListener("click", () => $("import-file").click());
$("import-file").addEventListener("change", async (event) => {
  const input = event.currentTarget;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    if (file.size > 4 * 1024 * 1024) throw new Error("Choose a JSON backup under 4 MB.");
    const importedStudents = readBackup(await file.text());
    if (!importedStudents.length) return toast("The backup contains no student records.");
    if (importedStudents.length > 5000) throw new Error("Split this backup into files of up to 5,000 students.");
    const count = plural(importedStudents.length, "record");
    askConfirm("Import " + count + "?", "Matching student IDs will be updated. Other records will be added to the directory.", "Import records", false, async () => {
      await request("import", { method: "POST", payload: { version: 1, students: importedStudents } });
      toast("Imported " + count + ".");
      await refreshDirectory();
    });
  } catch (error) {
    toast(error.message, true);
  }
});
