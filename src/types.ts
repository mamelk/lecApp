export type TrainingStatus = 'none' | 'in_progress' | 'completed';
export type AttendanceStatus = 'present' | 'late' | 'absent';
export type AttendanceType = 'mass' | 'meeting';

export interface Parish {
  id: string;
  name: string;
  city?: string;
  adminId: string;
  password?: string;
  address?: string;
  deanery?: string;
  diocese?: string;
}

export interface TrainingModule {
  id: string;
  parishId: string;
  name: string;
  description: string;
}

export interface Reader {
  id: string;
  parishId: string;
  name: string; // Used as display name (often Nom + Postnom + Prenom)
  postnom: string;
  prenom: string;
  birthDay?: number;
  birthMonth?: number;
  address?: string;
  phone?: string;
  email?: string;
  photoURL?: string;
  completedModules: string[];
  isActive: boolean;
  roles?: string[]; // Allowed roles for this reader
  trainingStatus?: TrainingStatus;
  /** Validation de la condition "en ordre avec la discipline" avant tout classement */
  disciplineValidated?: boolean;
  disciplineValidatedAt?: string; // ISO
  disciplineNote?: string;
  /** Dernier envoi (ou renvoi) en formation pour lacunes constatées */
  sentToTrainingAt?: string; // ISO
  /** 'public' = inscription faite depuis la page de la paroisse, sans code admin */
  registeredVia?: 'admin' | 'public';
  createdAt?: string; // ISO
}

export interface Mass {
  id: string;
  parishId: string;
  date: string; // ISO String
  title: string;
  maxReaders: number;
  fileData?: string;
  fileName?: string;
  fileType?: string;
  commentatorFileData?: string;
  commentatorFileName?: string;
  commentatorFileType?: string;
  reading1Passage?: string;
  psalmPassage?: string;
  reading2Passage?: string;
  gospelPassage?: string;
  intentionsFileData?: string;
  intentionsFileName?: string;
  intentionsFileType?: string;
}

export interface Attendance {
  id: string;
  parishId: string;
  massId: string;
  readerId: string;
  type: AttendanceType;
  status: AttendanceStatus;
  arrivalTime?: string; // ISO String
}

export interface ReaderAssignment {
  readerId: string;
  role: 'commentator' | 'reading1' | 'reading2' | 'universal_prayer';
  /**
   * Préparation liturgique du lecteur classé : répétition de la prestation,
   * confession, préparation spirituelle. Confirmé le samedi (dernière
   * réunion de préparation) uniquement quand tout est coché.
   */
  preparation?: {
    rehearsal?: boolean; // Répétition de la prestation
    confession?: boolean;
    spiritual?: boolean;
    confirmed?: boolean; // Confirmation du samedi
    confirmedAt?: string; // ISO
  };
}

export interface Planning {
  id: string;
  parishId: string;
  massId: string;
  assignments: ReaderAssignment[];
  isFinalized: boolean;
  /** Date de dernière proposition automatique (si créée par le classement auto) */
  proposedAt?: string; // ISO
  proposedBy?: 'auto' | 'manual';
}

export interface Meeting {
  id: string;
  parishId: string;
  title: string;
  date: string;
  location?: string;
  description?: string;
}

/**
 * Réponse d'un lecteur à son assignation, écrite depuis la page publique
 * (« Je confirme » / « Je ne serai pas là »). Le lecteur n'a pas de compte :
 * la clé du document est `<planningId>_<readerId>`.
 */
export interface AssignmentResponse {
  id: string;
  parishId: string;
  massId: string;
  planningId: string;
  readerId: string;
  status: 'confirmed' | 'declined';
  message?: string | null;
  createdAt: string; // ISO
  updatedAt: string; // ISO
}

export interface Feedback {
  id: string;
  parishId: string;
  massId: string;
  readerId: string;
  comment: string;
  rating: number;
  createdAt: string;
}

export interface Excuse {
  id: string;
  parishId: string;
  readerId: string;
  message: string;
  date: string; // The date of the meeting/mass
  createdAt: string; // ISO String
  approved?: boolean;
}

export interface Contribution {
  id: string;
  parishId: string;
  readerId: string;
  amount: number;
  month: number;
  year: number;
  date: string; // ISO
}

export interface Report {
  id: string;
  parishId: string;
  title: string;
  date: string;
  pdfData?: string;
  pdfName?: string;
  pdfType?: string;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
  }
}
