export const SEMESTERS = Array.from({ length: 8 }, (_, index) => index + 1);
const STATUSES = ["Active", "On leave", "Graduated"];

function stringField(value, label, maxLength, required = false) {
  if (value == null) value = "";
  if (typeof value !== "string") throw new Error(label + " must be text.");
  const cleaned = value.trim();
  if (required && !cleaned) throw new Error(label + " is required.");
  if (cleaned.length > maxLength) throw new Error(label + " is too long.");
  return cleaned;
}

class Person {
  #contact;

  constructor(record) {
    this.#contact = {
      name: stringField(record.name, "Full name", 100, true),
      email: stringField(record.email, "Email", 180),
      phone: stringField(record.phone, "Phone", 40),
      address: stringField(record.address, "Address", 300),
    };
    if (this.#contact.email && !/^[^\s@]+@[^\s@]+$/.test(this.#contact.email)) {
      throw new Error("Enter a valid email address.");
    }
  }

  toJSON() {
    return { ...this.#contact };
  }
}

export class Student extends Person {
  #enrollment;

  constructor(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error("Each student record must be an object.");
    }
    super(record);
    const id = stringField(record.id, "Student ID", 40, true);
    const department = stringField(record.department, "Department", 100, true);
    const semester = Number(record.semester);
    const status = record.status ?? "Active";
    if (!SEMESTERS.includes(semester) || !["string", "number"].includes(typeof record.semester)) {
      throw new Error("Choose a semester from 1 to 8.");
    }
    if (!STATUSES.includes(status)) throw new Error("Choose a valid enrollment status.");
    this.#enrollment = { id, department, semester, status };
  }

  toJSON() {
    return { ...super.toJSON(), ...this.#enrollment };
  }
}

const keyFor = (id) => id.toLowerCase();

export function readBackup(raw) {
  let backup;
  try {
    backup = JSON.parse(raw);
  } catch {
    throw new Error("Choose a valid JSON backup file.");
  }
  if (backup?.version !== 1 || !Array.isArray(backup.students)) {
    throw new Error("Choose a JSON backup exported from CampusDesk.");
  }
  const students = backup.students.map((record, index) => {
    try {
      return new Student(record);
    } catch (error) {
      throw new Error("Record " + (index + 1) + ". " + error.message);
    }
  });
  if (new Set(students.map((student) => keyFor(student.toJSON().id))).size !== students.length) {
    throw new Error("The backup contains duplicate student IDs.");
  }
  return students;
}

export function makeBackup(records) {
  return JSON.stringify({ version: 1, students: records.map((record) => new Student(record).toJSON()) }, null, 2);
}

export function makeCsv(records) {
  const columns = [
    ["Student ID", "id"], ["Full name", "name"], ["Department", "department"],
    ["Semester", "semester"], ["Email", "email"], ["Phone", "phone"],
    ["Address", "address"], ["Status", "status"],
  ];
  const quote = (value) => {
    const text = String(value);
    const safe = /^[\s]*[=+\-@]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const header = columns.map(([title]) => quote(title)).join(",");
  const rows = records.map((student) => columns.map(([, field]) => quote(student[field])).join(","));
  return "\uFEFF" + [header, ...rows].join("\r\n") + "\r\n";
}
