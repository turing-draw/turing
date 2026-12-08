import { runAuthoredCourse } from '../authored-course.mjs';

export const name='authored-course-1024';
export const tier='fast';
export const timeoutMs=150000;
export const run=h=>runAuthoredCourse(h,'1024');
