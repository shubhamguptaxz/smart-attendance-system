export interface Student {
  id: string;
  name: string;
  className: string;
  imageBase64: string;
  imageType: string;
  imageUrl: string; // Used for display (Data URL)
}

export enum AttendanceStatus {
  Present = 'Present',
  Absent = 'Absent',
  Review = 'Needs Review',
}

export interface AttendanceRecord {
  name: string;
  status: AttendanceStatus;
  note?: string;
}

export interface BoundingBox {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface DetectedFace {
  name: string;
  box: BoundingBox;
}

export interface ReviewItem {
  name: string;
  reason: string;
}

export interface GeminiAttendanceResponse {
  present: { name: string; box: BoundingBox | null }[];
  absent: string[];
  review: ReviewItem[];
}
