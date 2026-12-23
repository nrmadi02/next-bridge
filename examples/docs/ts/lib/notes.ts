import { randomUUID } from "node:crypto";

export type Note = { id: string; text: string; owner: string };

const shared = globalThis as typeof globalThis & { notes?: Map<string, Note> };

/** A real app uses a database. */
export const notes: Map<string, Note> = (shared.notes ??= new Map());

export function addNote(owner: string, text: string): Note {
  const note = { id: randomUUID(), text, owner };
  notes.set(note.id, note);
  return note;
}
