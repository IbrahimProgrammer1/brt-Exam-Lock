export type UserRole = 'admin' | 'teacher' | 'student';

export type ExamSessionStatus =
  | 'PENDING_AUTHORIZATION'
  | 'AUTHORIZED'
  | 'IN_PROGRESS'
  | 'SUSPENDED'
  | 'RESUME_PENDING'
  | 'TERMINATED'
  | 'SUBMITTED'
  | 'AUTO_SUBMITTED'
  | 'EXPIRED'
  | 'CANCELLED';

export type IncidentEventType =
  | 'FULLSCREEN_EXIT'
  | 'PAGE_HIDDEN'
  | 'WINDOW_BLUR'
  | 'CONNECTION_INTERRUPTION'
  | 'HEARTBEAT_MISSED'
  | 'UNUSUAL_SESSION_RECONNECT'
  | 'MANUAL_TEACHER_FLAG';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  isActive: boolean;
  studentNumber?: string | null;
  studentId?: string | null;
  batchId?: string | null;
  batchName?: string | null;
  teacherId?: string | null;
  employeeNumber?: string | null;
}

export interface AuthStatusResponse {
  initialized: boolean;
  requiresBootstrapPasscode: boolean;
  dbDriver: 'sqlite' | 'supabase';
}

export interface LoginResponse {
  token: string;
  expiresAt: string;
  user: AuthUser;
}

export interface RoleOverviewResponse {
  role: UserRole;
  generatedAt: string;
  metrics: Record<string, number>;
  recentAuditCount?: number;
  recentAudits?: AuditLogRecord[];
}

export interface BatchRecord {
  id: string;
  name: string;
  description: string;
  isActive: boolean;
  studentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ClassRecord {
  id: string;
  name: string;
  description: string;
  isActive: boolean;
  studentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SubjectRecord {
  id: string;
  name: string;
  code: string | null;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface StudentRecord {
  id: string;
  profileId: string;
  fullName: string;
  email: string;
  studentNumber: string;
  batchId: string | null;
  batchName: string | null;
  classId: string | null;
  className: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface TeacherRecord {
  id: string;
  profileId: string;
  fullName: string;
  email: string;
  employeeNumber: string | null;
  isActive: boolean;
  assignedExamCount: number;
  createdAt: string;
}

export interface AuditLogRecord {
  id: string;
  actorProfileId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  actorRole: UserRole | null;
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface CsvImportResult {
  totalRows: number;
  importedCount: number;
  skippedCount: number;
  errors: Array<{ row: number; identifier: string; message: string }>;
}

export type QuestionType = 'mcq_single' | 'mcq_multi' | 'short_text' | 'long_text';
export type QuestionDifficulty = 'easy' | 'medium' | 'hard';
export type QuestionStatus = 'draft' | 'published' | 'archived';
export type MultiSelectScoring = 'exact_match' | 'partial_credit';

export interface QuestionBankRecord {
  id: string;
  name: string;
  subjectId: string;
  subjectName: string;
  subjectCode: string | null;
  description: string;
  createdBy: string | null;
  totalQuestions: number;
  draftCount: number;
  publishedCount: number;
  archivedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface QuestionOptionRecord {
  id: string;
  optionText: string;
  optionOrder: number;
  isCorrect: boolean;
}

export interface QuestionContentConfig {
  multiSelectScoring?: MultiSelectScoring;
  maxLength?: number | null;
}

export interface QuestionCorrectAnswerConfig {
  optionIds?: string[];
  referenceAnswer?: string | null;
  caseSensitive?: boolean;
  gradingRubric?: string | null;
}

export interface QuestionRecord {
  id: string;
  questionBankId: string;
  questionType: QuestionType;
  topic: string;
  prompt: string;
  codeBlock: string | null;
  mediaUrl: string | null;
  difficulty: QuestionDifficulty;
  marks: number;
  negativeMarks: number;
  shuffleOptions: boolean;
  content: QuestionContentConfig;
  correctAnswer: QuestionCorrectAnswerConfig;
  explanation: string | null;
  status: QuestionStatus;
  options: QuestionOptionRecord[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BulkQuestionImportResult {
  totalRows: number;
  importedCount: number;
  skippedCount: number;
  errors: Array<{ row: number; promptPreview: string; message: string }>;
}

export interface StudentQuestionOptionPayload {
  id: string;
  optionText: string;
  displayOrder: number;
}

export interface StudentQuestionPayload {
  id: string;
  questionType: QuestionType;
  topic: string;
  prompt: string;
  codeBlock: string | null;
  mediaUrl: string | null;
  marks: number;
  negativeMarks: number;
  multiSelectScoring?: MultiSelectScoring;
  maxLength?: number | null;
  options: StudentQuestionOptionPayload[];
}

export type ExamStatus = 'draft' | 'scheduled' | 'active' | 'completed' | 'archived';

export interface ViolationPolicy {
  warningThreshold: number;
  suspendThreshold: number;
  requireFullscreen: boolean;
}

export interface ExamTeacherAssignmentRecord {
  teacherId: string;
  profileId: string;
  fullName: string;
  email: string;
  employeeNumber: string | null;
  canSuspend: boolean;
  canResume: boolean;
}

export interface ExamBatchAssignmentRecord {
  batchId: string;
  name: string;
  studentCount: number;
}

export interface ExamStudentAssignmentRecord {
  studentId: string;
  profileId: string;
  fullName: string;
  email: string;
  studentNumber: string;
  batchName: string | null;
}

export interface ExamRecord {
  id: string;
  title: string;
  description: string;
  instructions: string;
  subjectId: string;
  subjectName: string;
  subjectCode: string | null;
  questionBankId: string;
  questionBankName: string;
  publishedQuestionsInBank: number;
  durationSeconds: number;
  availableFrom: string;
  availableUntil: string;
  totalMarks: number;
  passingMarks: number;
  questionsToSelect: number;
  randomizeQuestions: boolean;
  randomizeOptions: boolean;
  allowPreviousNavigation: boolean;
  allowManualQrFallback: boolean;
  resultReleaseAt: string | null;
  resultsReleased: boolean;
  showExplanations: boolean;
  status: ExamStatus;
  violationPolicy: ViolationPolicy;
  assignedBatchCount: number;
  assignedStudentCount: number;
  assignedTeacherCount: number;
  sessionCount: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExamDetailRecord extends ExamRecord {
  assignedBatches: ExamBatchAssignmentRecord[];
  assignedStudents: ExamStudentAssignmentRecord[];
  assignedTeachers: ExamTeacherAssignmentRecord[];
}

export interface TeacherAssignedExamRecord {
  id: string;
  title: string;
  subjectName: string;
  subjectCode: string | null;
  status: ExamStatus;
  durationSeconds: number;
  availableFrom: string;
  availableUntil: string;
  totalMarks: number;
  questionsToSelect: number;
  allowManualQrFallback: boolean;
  canSuspend: boolean;
  canResume: boolean;
  assignedStudentsCount: number;
  pendingAuthorizationCount: number;
  inProgressCount: number;
  suspendedCount: number;
}

export interface StudentAssignedExamRecord {
  id: string;
  title: string;
  description: string;
  instructions: string;
  subjectName: string;
  subjectCode: string | null;
  status: ExamStatus;
  durationSeconds: number;
  availableFrom: string;
  availableUntil: string;
  totalMarks: number;
  passingMarks: number;
  questionsToSelect: number;
  allowPreviousNavigation: boolean;
  requireFullscreen: boolean;
  resultsReleased: boolean;
  availabilityWindow: 'upcoming' | 'open' | 'closed';
  sessionId: string | null;
  sessionStatus: ExamSessionStatus | null;
  endsAt: string | null;
}

export type QrTokenPurpose = 'INITIAL_AUTH' | 'RE_ENTRY';

export interface StudentCheckInState {
  sessionId: string;
  examId: string;
  examTitle: string;
  subjectName: string;
  subjectCode: string | null;
  durationSeconds: number;
  availableFrom: string;
  availableUntil: string;
  instructions: string;
  allowManualQrFallback: boolean;
  studentName: string;
  studentNumber: string;
  batchName: string | null;
  sessionStatus: ExamSessionStatus;
  authorizedAt: string | null;
  authorizedByName: string | null;
  qrToken: string | null;
  qrPurpose: QrTokenPurpose | null;
  qrExpiresAt: string | null;
  ttlSeconds: number;
  serverNow: string;
}

export interface TeacherQrValidationResult {
  valid: boolean;
  tokenId: string;
  sessionId: string;
  purpose: QrTokenPurpose;
  expiresAt: string;
  serverNow: string;
  sessionStatus: ExamSessionStatus;
  student: {
    id: string;
    fullName: string;
    studentNumber: string;
    batchName: string | null;
    profilePhotoPath: string | null;
  };
  exam: {
    id: string;
    title: string;
    subjectName: string;
    subjectCode: string | null;
    allowManualQrFallback: boolean;
  };
  previousAttemptWarning: string | null;
}

export interface TeacherQrAuthorizeResult {
  sessionId: string;
  examId: string;
  studentId: string;
  sessionStatus: ExamSessionStatus;
  authorizedAt: string | null;
  authorizedByName: string;
}

export interface TeacherExamCheckInItem {
  sessionId: string;
  studentId: string;
  studentName: string;
  studentNumber: string;
  batchName: string | null;
  status: ExamSessionStatus;
  authorizedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type WsServerEvent =
  | { type: 'ws:connected'; timestamp: string }
  | { type: 'ws:authenticated'; userId: string; role: UserRole; serverNow: string }
  | { type: 'ws:error'; message: string }
  | {
      type: 'session:updated';
      sessionId: string;
      examId: string;
      status: ExamSessionStatus;
      authorizedAt: string | null;
      authorizedByName: string | null;
      serverNow: string;
    }
  | {
      type: 'checkin:updated';
      examId: string;
      sessionId: string;
      studentId: string;
      status: ExamSessionStatus;
      serverNow: string;
    }
  | {
      type: 'incident:recorded';
      examId: string;
      sessionId: string;
      studentId: string;
      eventType: IncidentEventType;
      severity: 'low' | 'medium' | 'high';
      sessionStatus: ExamSessionStatus;
      serverNow: string;
    }
  | {
      type: 'monitor:heartbeat';
      examId: string;
      sessionId: string;
      studentId: string;
      lastHeartbeatAt: string;
      serverNow: string;
    };

export interface AnswerPayload {
  selectedOptionId?: string | null;
  selectedOptionIds?: string[];
  textAnswer?: string;
}

export interface SavedAnswerState {
  questionId: string;
  answer: AnswerPayload;
  version: number;
  savedAt: string;
}

export interface StudentExamAttemptState {
  sessionId: string;
  examId: string;
  examTitle: string;
  subjectName: string;
  subjectCode: string | null;
  instructions: string;
  status: ExamSessionStatus;
  durationSeconds: number;
  startedAt: string;
  endsAt: string;
  submittedAt: string | null;
  allowPreviousNavigation: boolean;
  requireFullscreen: boolean;
  warningThreshold: number;
  suspendThreshold: number;
  activePenaltyCount: number;
  suspensionReason: string | null;
  terminationReason: string | null;
  passingMarks: number;
  totalAttemptMarks: number;
  serverNow: string;
  questions: StudentQuestionPayload[];
  answers: Record<string, SavedAnswerState>;
}

export interface SaveAnswerResult {
  sessionId: string;
  questionId: string;
  answer: AnswerPayload;
  version: number;
  savedAt: string;
  serverNow: string;
}

export interface SubmitExamResult {
  sessionId: string;
  examId: string;
  status: 'SUBMITTED' | 'AUTO_SUBMITTED' | 'EXPIRED';
  submittedAt: string;
  answeredCount: number;
  totalQuestions: number;
  serverNow: string;
}

export type IncidentSeverity = 'low' | 'medium' | 'high';
export type IncidentReviewStatus = 'pending' | 'acknowledged' | 'approved_resume' | 'rejected';

export interface HeartbeatAckResult {
  sessionId: string;
  status: ExamSessionStatus;
  lastHeartbeatAt: string | null;
  endsAt: string | null;
  serverNow: string;
}

export interface RecordIncidentResult {
  recorded: boolean;
  deduplicated: boolean;
  incidentId: string | null;
  action: 'ignored' | 'logged' | 'warned' | 'suspended' | 'terminated';
  sessionStatus: ExamSessionStatus;
  penaltyCount: number;
  warningThreshold: number;
  suspendThreshold: number;
  warningMessage: string | null;
  suspensionReason: string | null;
  terminationReason: string | null;
  serverNow: string;
}

export interface TeacherMonitorSessionItem {
  sessionId: string;
  studentId: string;
  studentName: string;
  studentNumber: string;
  batchName: string | null;
  status: ExamSessionStatus;
  startedAt: string | null;
  endsAt: string | null;
  submittedAt: string | null;
  suspendedAt: string | null;
  suspensionReason: string | null;
  terminatedAt: string | null;
  terminationReason: string | null;
  lastHeartbeatAt: string | null;
  heartbeatAgeSeconds: number | null;
  isHeartbeatStale: boolean;
  answeredCount: number;
  totalQuestions: number;
  incidentCount: number;
  penaltyIncidentCount: number;
}

export interface TeacherIncidentRecord {
  id: string;
  sessionId: string;
  examId: string;
  studentId: string;
  studentName: string;
  studentNumber: string;
  eventType: IncidentEventType;
  severity: IncidentSeverity;
  metadata: Record<string, unknown>;
  serverRecordedAt: string;
  reviewStatus: IncidentReviewStatus;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}

export interface TeacherExamMonitorSnapshot {
  exam: {
    id: string;
    title: string;
    subjectName: string;
    subjectCode: string | null;
    status: ExamStatus;
    durationSeconds: number;
    availableFrom: string;
    availableUntil: string;
    violationPolicy: ViolationPolicy;
    canSuspend: boolean;
    canResume: boolean;
  };
  summary: {
    totalSessions: number;
    pendingAuthorization: number;
    authorized: number;
    inProgress: number;
    suspended: number;
    terminated: number;
    submitted: number;
    staleHeartbeats: number;
    totalIncidents: number;
  };
  sessions: TeacherMonitorSessionItem[];
  incidents: TeacherIncidentRecord[];
  serverNow: string;
}

export type ExamResultStatus = 'pending_review' | 'graded' | 'passed' | 'failed';

export interface DescriptiveGradeItem {
  awardedMarks: number;
  feedback: string;
  gradedByName: string | null;
  gradedAt: string;
}

export interface DescriptiveQueueItem {
  sessionId: string;
  examId: string;
  examTitle: string;
  subjectName: string;
  subjectCode: string | null;
  questionId: string;
  displayOrder: number;
  questionType: 'short_text' | 'long_text';
  prompt: string;
  topic: string;
  maxMarks: number;
  referenceAnswer: string | null;
  gradingRubric: string | null;
  studentId: string;
  studentName: string;
  studentNumber: string;
  batchName: string | null;
  sessionStatus: ExamSessionStatus;
  submittedAt: string | null;
  answerText: string;
  answerSavedAt: string | null;
  existingGrade: DescriptiveGradeItem | null;
}

export interface DescriptiveGradingQueueSnapshot {
  pendingCount: number;
  gradedCount: number;
  totalCount: number;
  items: DescriptiveQueueItem[];
}

export interface GradeDescriptiveResponseResult {
  sessionId: string;
  questionId: string;
  awardedMarks: number;
  feedback: string;
  gradedAt: string;
  gradedByName: string;
  objectiveMarks: number;
  descriptiveMarks: number | null;
  totalMarks: number;
  passingMarks: number;
  maxExamMarks: number;
  resultStatus: ExamResultStatus;
  pendingDescriptiveCount: number;
}

export interface ExamReleaseResult {
  examId: string;
  resultsReleased: boolean;
  resultReleaseAt: string | null;
  showExplanations: boolean;
  releasedCount: number;
}

export interface AdminExamResultRow {
  resultId: string;
  sessionId: string;
  examId: string;
  examTitle: string;
  subjectName: string;
  subjectCode: string | null;
  studentId: string;
  studentName: string;
  studentNumber: string;
  batchName: string | null;
  sessionStatus: ExamSessionStatus;
  objectiveMarks: number;
  descriptiveMarks: number | null;
  totalMarks: number;
  maxMarks: number;
  passingMarks: number;
  resultStatus: ExamResultStatus;
  pendingDescriptiveCount: number;
  incidentCount: number;
  penaltyIncidentCount: number;
  startedAt: string | null;
  submittedAt: string | null;
  gradedAt: string | null;
  releasedAt: string | null;
  effectivelyReleased: boolean;
  showExplanations: boolean;
}

export interface AdminResultsSnapshot {
  summary: {
    totalResults: number;
    pendingReviewCount: number;
    passedCount: number;
    failedCount: number;
    averageTotalMarks: number;
    releasedResultsCount: number;
  };
  items: AdminExamResultRow[];
}

export interface StudentResultSummaryItem {
  sessionId: string;
  examId: string;
  examTitle: string;
  subjectName: string;
  subjectCode: string | null;
  sessionStatus: ExamSessionStatus;
  submittedAt: string | null;
  resultsReleased: boolean;
  resultReleaseAt: string | null;
  showExplanations: boolean;
  objectiveMarks: number | null;
  descriptiveMarks: number | null;
  totalMarks: number | null;
  maxMarks: number;
  passingMarks: number;
  resultStatus: ExamResultStatus | 'unreleased';
  releasedAt: string | null;
}

export interface StudentReleasedResultQuestion {
  questionId: string;
  displayOrder: number;
  questionType: QuestionType;
  topic: string;
  prompt: string;
  codeBlock: string | null;
  mediaUrl: string | null;
  maxMarks: number;
  studentAnswerText: string;
  awardedMarks: number | null;
  graderFeedback: string | null;
  explanation: string | null;
  correctAnswerSummary: string | null;
}

export interface StudentReleasedResultDetail {
  sessionId: string;
  examId: string;
  examTitle: string;
  subjectName: string;
  subjectCode: string | null;
  sessionStatus: ExamSessionStatus;
  submittedAt: string | null;
  releasedAt: string | null;
  showExplanations: boolean;
  objectiveMarks: number;
  descriptiveMarks: number | null;
  totalMarks: number;
  maxMarks: number;
  passingMarks: number;
  resultStatus: ExamResultStatus;
  questions: StudentReleasedResultQuestion[];
}



