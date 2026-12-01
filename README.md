# SentinelExam AI — Online Examination & AI Proctoring Platform

Production-ready, full-stack **Online Examination & AI Proctoring Web Application** built with Next.js App Router, TypeScript, Tailwind CSS, shadcn/ui, Shared Firebase (Auth, Firestore, Storage), Gemini API (`@google/genai`), Browser AI Proctoring (`@vladmandic/face-api`, `@mediapipe/tasks-vision`, `@tensorflow/tfjs` + COCO-SSD, Web Audio VAD), and LiveKit WebRTC.

Designed with a **shared-ready Firebase backend** so a Native Android Student App can connect directly to the exact same Authentication, Firestore collections, Storage buckets, and LiveKit rooms.

---

## 1. Quick Start

1. Copy `.env.local.example` to `.env.local` and fill in your credentials:
   - `NEXT_PUBLIC_FIREBASE_*` (from Firebase Console Web App config)
   - `GEMINI_API_KEY` (from Google AI Studio)
   - `NEXT_PUBLIC_LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (from LiveKit Cloud or self-hosted LiveKit server)

2. Deploy Firebase security rules and indexes (optional for initial dev, recommended for production):
   - `firestore.rules`
   - `storage.rules`
   - `firestore.indexes.json`

3. Install dependencies and run the development server:
   ```bash
   npm install
   npm run dev
   ```

---

## 2. Shared Firestore Schema (Web & Native Android Compatible)

- **`users/{uid}`**: `{ uid, name, email, role: "teacher" | "student", photoUrl, faceDescriptor: number[], instituteId?, createdAt, updatedAt }`
  - `faceDescriptor` stores a 128-element `number[]` Euclidean facial embedding for exam-day biometric matching.
- **`exams/{examId}`**: `{ id, title, description?, createdBy, createdByName?, durationMinutes, passingScorePercent, maxStrikes, gracePeriodSec, status: "draft" | "published" | "archived", shuffleQuestions, shuffleOptions, questions: [{ id, text, options, correctOptionIndex, explanation? }], createdAt, updatedAt }`
- **`attempts/{attemptId}`**: `{ id, examId, examTitle?, studentId, studentName?, studentEmail?, studentPhotoUrl?, status: "in_progress" | "submitted" | "terminated", answers: Record<string, number>, score, correctCount, totalQuestions, passed, strikeCount, currentQuestionIndex, markedForReview, questionOrder, optionOrders, proctoringStatus: "safe" | "warning" | "violation", teacherWarning, terminatedReason, startedAt, submittedAt, lastHeartbeatAt }`
- **`violations/{violationId}`**: `{ id, attemptId, examId, studentId, studentName?, type, severity, description, snapshotUrl, timestamp }`

### LiveKit Room Convention (Web & Android)
- Room name: `exam_${examId}`
- Student participant identity: `student_${studentId}_${attemptId}` with metadata `{ studentId, studentName, attemptId }`

---

## 3. Folder Structure

- `app/` — App Router pages (`/`, `/teacher`, `/teacher/create`, `/teacher/exams/[examId]`, `/teacher/war-room`, `/teacher/results`, `/student`, `/student/exam/[examId]`) and API routes (`/api/exams/parse-pdf`, `/api/livekit/token`).
- `components/` — Modular UI primitives (`ui/`), Auth & Face Capture (`auth/`), Teacher modules (`teacher/`), and Student Pre-Flight + Exam Room (`student/`).
- `lib/` — `firebase.ts`, `firebase-db.ts`, `gemini.ts`, `utils.ts`, and `proctoring/` (`face-recognition.ts`, `head-gaze-tracker.ts`, `object-detector.ts`, `audio-monitor.ts`).
- `hooks/` — `use-proctoring.ts` and `use-livekit-publisher.ts`.
- `public/models/` — Locally bundled `face-api` weights, MediaPipe `face_landmarker.task` + WASM, and TensorFlow.js WASM fallbacks.
