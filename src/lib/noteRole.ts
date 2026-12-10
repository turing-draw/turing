import type { Lesson, LessonNode } from './types';
import { noteRole as sharedNoteRole, canvasLesson as sharedCanvasLesson, type NoteRole } from '../../shared/note-role.ts';

export type { NoteRole };
export function noteRole(node: Pick<LessonNode, 'kind' | 'role' | 'label'>): NoteRole {
  return sharedNoteRole(node);
}
export function canvasLesson(lesson: Lesson): Lesson {
  return sharedCanvasLesson(lesson);
}
