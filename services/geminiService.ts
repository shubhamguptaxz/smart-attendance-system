import { GoogleGenAI, Type } from '@google/genai';
import type { Student, GeminiAttendanceResponse, BoundingBox } from '../types';
import { resizeImage } from '../utils/fileUtils';

// Model name can be changed in .env.local (GEMINI_MODEL) without touching the code.
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const MAX_CONCURRENT_REQUESTS = 3; // avoids hitting API rate limits on big classes
const MAX_RETRIES = 2; // retry temporary failures (network, 429, 503)
const CLASSROOM_MAX_DIMENSION = 2048; // enough detail for faces, small enough to upload fast
const DUPLICATE_FACE_IOU = 0.6; // two students matched to (almost) the same face

const KEY_STORAGE_NAME = 'gemini_api_key';

/** Key entered by the visitor (stored only in this browser), else the local dev key from .env.local. */
export const getApiKey = (): string => {
  try {
    return localStorage.getItem(KEY_STORAGE_NAME) || process.env.API_KEY || '';
  } catch {
    return process.env.API_KEY || '';
  }
};

export const saveApiKey = (key: string): void => {
  localStorage.setItem(KEY_STORAGE_NAME, key.trim());
};

export const clearApiKey = (): void => {
  localStorage.removeItem(KEY_STORAGE_NAME);
};

// Created lazily so a missing API key shows a friendly error instead of a blank page.
let client: GoogleGenAI | null = null;
let clientKey = '';
const getClient = (): GoogleGenAI => {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error('Gemini API key is missing. Paste your key in the "Gemini API key" box at the top of the page.');
  }
  if (!client || clientKey !== apiKey) {
    client = new GoogleGenAI({ apiKey });
    clientKey = apiKey;
  }
  return client;
};

// Schema for checking a single student's presence.
const presenceCheckSchema = {
  type: Type.OBJECT,
  properties: {
    isPresent: {
      type: Type.BOOLEAN,
      description: 'Set to true if the student is present, false otherwise.',
    },
    box: {
      type: Type.OBJECT,
      description: "If present, the normalized (0 to 1) bounding box coordinates of the student's face.",
      properties: {
        top: { type: Type.NUMBER },
        right: { type: Type.NUMBER },
        bottom: { type: Type.NUMBER },
        left: { type: Type.NUMBER },
      },
      required: ['top', 'right', 'bottom', 'left'],
    },
  },
  required: ['isPresent'],
};

interface PresenceCheckResponse {
  isPresent: boolean;
  box?: BoundingBox;
}

type CheckResult =
  | { studentName: string; outcome: 'present'; box: BoundingBox | null }
  | { studentName: string; outcome: 'absent' }
  | { studentName: string; outcome: 'error'; message: string };

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** Makes the box safe to draw: handles 0-1000 scale answers, clamps to 0-1, rejects empty boxes. */
const normalizeBox = (box?: BoundingBox): BoundingBox | null => {
  if (!box) return null;
  const values = [box.top, box.right, box.bottom, box.left];
  if (values.some(v => typeof v !== 'number' || Number.isNaN(v))) return null;

  // Gemini sometimes answers on a 0-1000 scale; convert it back to 0-1.
  const scale = Math.max(...values) > 1 ? 1000 : 1;
  const normalized = {
    top: clamp01(box.top / scale),
    right: clamp01(box.right / scale),
    bottom: clamp01(box.bottom / scale),
    left: clamp01(box.left / scale),
  };
  if (normalized.right <= normalized.left || normalized.bottom <= normalized.top) return null;
  return normalized;
};

/** Intersection-over-union: how much two boxes overlap (0 = none, 1 = identical). */
const iou = (a: BoundingBox, b: BoundingBox): number => {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (width <= 0 || height <= 0) return 0;
  const intersection = width * height;
  const areaA = (a.right - a.left) * (a.bottom - a.top);
  const areaB = (b.right - b.left) * (b.bottom - b.top);
  return intersection / (areaA + areaB - intersection);
};

/** Runs `worker` over all items, but never more than `limit` at the same time. */
const runWithConcurrency = async <T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> => {
  const results: R[] = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
};

/**
 * Checks if a single student is present in the classroom photo.
 * Temporary failures are retried; a permanent failure is reported as an error
 * (NOT as "absent") so a network problem never marks a present student absent.
 */
const checkStudentPresence = async (
  classroomImageBase64: string,
  classroomImageType: string,
  student: Student
): Promise<CheckResult> => {
  // Remove characters that could break out of the prompt text.
  const safeName = student.name.replace(/["'`\r\n]/g, ' ').trim();

  const prompt = `
    You are an AI facial recognition assistant. Your task is to determine if a specific student is present in a classroom photo.

    Instructions:
    1. The first image is the classroom photo.
    2. The second image is a reference photo of a student named "${safeName}".
    3. Carefully compare the reference photo to the faces in the classroom photo.
    4. If you find a clear match, respond with isPresent: true and the normalized (0 to 1) bounding box of their face.
    5. If you are not sure, or cannot find the student, respond with isPresent: false and do not include the box field.

    Respond with ONLY a valid JSON object that follows the provided schema.
  `;

  const contents = [
    { text: prompt },
    { inlineData: { mimeType: classroomImageType, data: classroomImageBase64 } },
    { inlineData: { mimeType: student.imageType, data: student.imageBase64 } },
  ];

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await getClient().models.generateContent({
        model: MODEL,
        contents: { parts: contents },
        config: {
          responseMimeType: 'application/json',
          responseSchema: presenceCheckSchema,
        },
      });

      const text = response.text?.trim();
      if (!text) throw new Error('The AI returned an empty response.');
      const result = JSON.parse(text) as PresenceCheckResponse;

      if (result.isPresent) {
        // Present even if the box is missing/invalid - we just can't draw it.
        return { studentName: student.name, outcome: 'present', box: normalizeBox(result.box) };
      }
      return { studentName: student.name, outcome: 'absent' };
    } catch (error) {
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(1000 * 2 ** attempt); // wait 1s, then 2s
      }
    }
  }

  console.error(`Error checking presence for student ${student.name}:`, lastError);
  return {
    studentName: student.name,
    outcome: 'error',
    message: lastError instanceof Error ? lastError.message : 'Unknown error',
  };
};

/**
 * Takes a classroom image and a list of students and returns an attendance report.
 * Each student is checked individually (focused prompt = better accuracy).
 */
export const takeAttendanceFromImages = async (
  classroomImage: File,
  students: Student[]
): Promise<GeminiAttendanceResponse> => {
  getClient(); // fail fast with a clear message if the key is missing

  const classroom = await resizeImage(classroomImage, CLASSROOM_MAX_DIMENSION);

  const results = await runWithConcurrency(students, MAX_CONCURRENT_REQUESTS, student =>
    checkStudentPresence(classroom.base64, classroom.mimeType, student)
  );

  // If every single request failed, the problem is the connection/key, not the students.
  if (results.length > 0 && results.every(r => r.outcome === 'error')) {
    const first = results[0];
    throw new Error(
      `Could not reach the AI service. ${first.outcome === 'error' ? first.message : ''}`.trim()
    );
  }

  const response: GeminiAttendanceResponse = { present: [], absent: [], review: [] };

  for (const result of results) {
    if (result.outcome === 'present') {
      response.present.push({ name: result.studentName, box: result.box });
    } else if (result.outcome === 'absent') {
      response.absent.push(result.studentName);
    } else {
      response.review.push({
        name: result.studentName,
        reason: 'The AI check failed for this student. Please re-run or mark manually.',
      });
    }
  }

  // Two students matched to the same face (look-alikes / twins): ask the teacher to verify.
  const conflicted = new Set<string>();
  for (let i = 0; i < response.present.length; i++) {
    for (let j = i + 1; j < response.present.length; j++) {
      const a = response.present[i];
      const b = response.present[j];
      if (a.box && b.box && iou(a.box, b.box) >= DUPLICATE_FACE_IOU) {
        conflicted.add(a.name);
        conflicted.add(b.name);
      }
    }
  }
  if (conflicted.size > 0) {
    response.present = response.present.filter(p => {
      if (conflicted.has(p.name)) {
        response.review.push({
          name: p.name,
          reason: 'Matched the same face as another student. Please verify manually.',
        });
        return false;
      }
      return true;
    });
  }

  return response;
};
