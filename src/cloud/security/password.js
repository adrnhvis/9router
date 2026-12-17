// Password hashing and verification (bcryptjs, cost 12).
import bcrypt from "bcryptjs";

const COST = 12;

export async function hashPassword(password) {
  if (typeof password !== "string" || password.length < 10) {
    throw new Error("Password must be at least 10 characters");
  }
  if (password.length > 512) throw new Error("Password too long");
  return bcrypt.hash(password, COST);
}

export async function verifyPassword(password, hash) {
  if (typeof password !== "string" || !password || !hash) return false;
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false;
  }
}
