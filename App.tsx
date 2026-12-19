
import React, { useState, useCallback, useMemo, useEffect } from 'react';
import type { Student, AttendanceRecord, DetectedFace } from './types';
import { AttendanceStatus } from './types';
import { takeAttendanceFromImages, getApiKey, saveApiKey, clearApiKey } from './services/geminiService';
import { resizeImage } from './utils/fileUtils';

const REFERENCE_PHOTO_MAX_DIMENSION = 512;

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `student-${Date.now()}-${Math.random().toString(36).slice(2)}`;

// Wraps a value for CSV and neutralises spreadsheet formulas (CSV injection).
const csvEscape = (value: string) => {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
};

const App: React.FC = () => {
  const [students, setStudents] = useState<Student[]>([]);
  const [classroomImage, setClassroomImage] = useState<File | null>(null);
  const [classroomImageUrl, setClassroomImageUrl] = useState<string | null>(null);
  
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [detectedFaces, setDetectedFaces] = useState<DetectedFace[]>([]);
  
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasApiKey, setHasApiKey] = useState<boolean>(() => !!getApiKey());

  // Load students from localStorage on initial render
  useEffect(() => {
    try {
      const savedStudentsJSON = localStorage.getItem('students');
      if (savedStudentsJSON) {
        const savedStudents: Omit<Student, 'imageUrl'>[] = JSON.parse(savedStudentsJSON);
        const loadedStudents: Student[] = savedStudents.map(s => ({
          ...s,
          imageUrl: `data:${s.imageType};base64,${s.imageBase64}`
        }));
        setStudents(loadedStudents);
      }
    } catch (err) {
      console.error("Failed to load students from localStorage", err);
      setError("Could not load saved student data.");
    }
  }, []);

  // Save students to localStorage whenever the list changes
  useEffect(() => {
    try {
      if (students.length > 0) {
        const studentsToSave = students.map(({ imageUrl, ...rest }) => rest);
        localStorage.setItem('students', JSON.stringify(studentsToSave));
      } else {
        localStorage.removeItem('students'); // Clean up if no students
      }
    } catch (err) {
      console.error("Failed to save students to localStorage", err);
      setError("Could not save student data.");
    }
  }, [students]);

  const handleStudentUpdate = (id: string, field: 'name' | 'className', value: string) => {
    setStudents(prev =>
      prev.map(student =>
        student.id === id ? { ...student, [field]: value } : student
      )
    );
  };
    
  const removeStudent = (id: string) => {
    setStudents(prev => prev.filter(s => s.id !== id));
  };

  const handleClassroomImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setClassroomImage(file);
      if (classroomImageUrl) {
        URL.revokeObjectURL(classroomImageUrl);
      }
      setClassroomImageUrl(URL.createObjectURL(file));
    }
  };

  const handleTakeAttendance = useCallback(async () => {
    if (!classroomImage || students.length === 0) {
      setError('Please add students and upload a classroom photo.');
      return;
    }
    
    const studentNames = students.map(s => s.name.trim());
    if (studentNames.some(name => name === '')) {
      setError('Please ensure all students have a name.');
      return;
    }
    const uniqueNames = new Set(studentNames.map(n => n.toLowerCase()));
    if (uniqueNames.size !== studentNames.length) {
      setError('Student names must be unique.');
      return;
    }

    setIsLoading(true);
    setError(null);
    setAttendance([]);
    setDetectedFaces([]);

    try {
      const result = await takeAttendanceFromImages(classroomImage, students);
      
      const presentRecords: AttendanceRecord[] = result.present.map(p => ({
        name: p.name,
        status: AttendanceStatus.Present,
      }));

      const absentRecords: AttendanceRecord[] = result.absent.map(name => ({
        name,
        status: AttendanceStatus.Absent,
      }));

      const reviewRecords: AttendanceRecord[] = result.review.map(r => ({
        name: r.name,
        status: AttendanceStatus.Review,
        note: r.reason,
      }));

      // Safety net: any student missing from the AI report is flagged for review (not silently absent).
      const reportedNames = new Set(
        [...presentRecords, ...absentRecords, ...reviewRecords].map(r => r.name)
      );
      const missingFromReport: AttendanceRecord[] = students
        .filter(s => !reportedNames.has(s.name))
        .map(s => ({
          name: s.name,
          status: AttendanceStatus.Review,
          note: 'No result was returned for this student.',
        }));

      const finalAttendance = [...presentRecords, ...absentRecords, ...reviewRecords, ...missingFromReport]
        .sort((a, b) => a.name.localeCompare(b.name));
      setAttendance(finalAttendance);

      const detected: DetectedFace[] = [];
      result.present.forEach(p => {
        if (p.box) detected.push({ name: p.name, box: p.box });
      });
      setDetectedFaces(detected);

    } catch (err) {
      setError(err instanceof Error ? err.message : 'An unknown error occurred.');
    } finally {
      setIsLoading(false);
    }
  }, [classroomImage, students]);
  
  const handleDownloadCSV = useCallback(() => {
    if (attendance.length === 0) return;
    const timestamp = new Date().toLocaleString();
    const headers = ['Student Name', 'Status', 'Timestamp'];
    const rows = attendance.map(record =>
      [csvEscape(record.name), record.status, csvEscape(timestamp)].join(',')
    );
    const csvContent = [headers.join(','), ...rows].join('\n');
    // Blob works for any characters (e.g. # or non-English names), unlike a data: URI.
    const blob = new Blob(['\ufeff' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `attendance_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, [attendance]);

  const isReady = useMemo(() => classroomImage && students.length > 0 && !isLoading && hasApiKey, [classroomImage, students, isLoading, hasApiKey]);

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 font-sans p-4 sm:p-6 lg:p-8">
      <div className="max-w-7xl mx-auto">
        <header className="text-center mb-8">
          <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold text-slate-800">
            Smart Attendance System
          </h1>
        </header>

        <ApiKeyBox onChange={setHasApiKey} />

        <main className="flex flex-col lg:flex-row gap-8 lg:gap-12">
          <div className="lg:w-1/2 flex-shrink-0 space-y-8">
            <StepCard step="1" title="Manage Student Roster">
              <AddStudentForm
                onAddStudent={async (name, className, file) => {
                  try {
                    // Shrink the photo: smaller storage, faster + cheaper AI calls.
                    const resized = await resizeImage(file, REFERENCE_PHOTO_MAX_DIMENSION);
                    const newStudent: Student = {
                      id: newId(),
                      name,
                      className,
                      imageBase64: resized.base64,
                      imageType: resized.mimeType,
                      imageUrl: resized.dataUrl,
                    };
                    setStudents(prev => [...prev, newStudent]);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not add the student photo.');
                  }
                }}
                setError={setError}
              />
              {students.length > 0 && <StudentList students={students} onUpdate={handleStudentUpdate} onRemove={removeStudent} />}
            </StepCard>
            
            <StepCard step="2" title="Upload Classroom Photo">
               <FileUploadButton onChange={handleClassroomImageChange} text="Select Classroom Image" />
              {classroomImageUrl && (
                <div className="mt-6 rounded-lg overflow-hidden border border-slate-200 shadow-md">
                  <img src={classroomImageUrl} alt="Classroom" className="w-full h-auto object-cover"/>
                </div>
              )}
            </StepCard>

            <div className="bg-white rounded-lg p-6 shadow-lg border border-slate-200 border-t-4 border-blue-600">
              <h3 className="text-xl sm:text-2xl font-semibold text-slate-800 mb-4 flex items-center">
                <span className="bg-blue-600 text-white rounded-full h-8 w-8 text-sm font-bold flex items-center justify-center mr-3">3</span>
                Generate Report
              </h3>
              <button
                onClick={handleTakeAttendance}
                disabled={!isReady}
                className={`w-full py-3 px-4 font-bold text-lg rounded-lg transition-all duration-300 flex items-center justify-center gap-2
                  ${isReady 
                    ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-lg hover:shadow-blue-600/30' 
                    : 'bg-slate-200 text-slate-500 cursor-not-allowed'}`}
              >
                {isLoading ? <Spinner /> : '✨ Analyze & Generate Report'}
              </button>
            </div>
          </div>

          <div className="lg:w-1/2 flex-1">
             <div className="sticky top-8 bg-white rounded-lg p-6 shadow-lg border border-slate-200 min-h-[500px] flex flex-col">
                <h2 className="text-2xl sm:text-3xl font-bold mb-6 text-center text-slate-800">Attendance Report</h2>
                {isLoading ? (
                  <div className="flex-grow flex flex-col items-center justify-center text-center">
                    <Spinner size="lg"/>
                    <p className="mt-4 text-lg text-slate-600">AI is analyzing the classroom...</p>
                    <p className="text-sm text-slate-500">This may take a moment.</p>
                  </div>
                ) : error ? (
                    <div className="flex-grow flex items-center justify-center">
                        <ErrorMessage message={error} />
                    </div>
                ) : attendance.length > 0 ? (
                  <div className="space-y-6">
                    <AttendanceResultDisplay attendance={attendance} onDownloadCSV={handleDownloadCSV} />
                    <ClassroomResultDisplay imageUrl={classroomImageUrl!} faces={detectedFaces} />
                  </div>
                ) : (
                   <ResultsPlaceholder />
                )}
              </div>
          </div>
        </main>
      </div>
    </div>
  );
};

// --- Sub-components ---

const ApiKeyBox: React.FC<{ onChange: (hasKey: boolean) => void }> = ({ onChange }) => {
  const [value, setValue] = useState('');
  const [hasKey, setHasKey] = useState<boolean>(() => !!getApiKey());

  const handleSave = () => {
    if (!value.trim()) return;
    saveApiKey(value);
    setValue('');
    setHasKey(true);
    onChange(true);
  };

  const handleClear = () => {
    clearApiKey();
    const stillHasKey = !!getApiKey(); // a local dev key from .env.local may remain
    setHasKey(stillHasKey);
    onChange(stillHasKey);
  };

  return (
    <div className="mb-8 bg-white rounded-lg p-5 shadow border border-slate-200">
      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="flex-1">
          <h2 className="text-base font-semibold text-slate-800">
            Gemini API key {hasKey && <span className="text-green-700 text-sm font-bold ml-2">✅ Key ready</span>}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Get a free key at{' '}
            <a className="text-blue-600 underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a>.
            It is stored only in this browser. Photos are sent to Google Gemini for analysis, so use only photos you have consent for.
          </p>
        </div>
        <div className="flex gap-2 md:w-1/2">
          <input
            type="password"
            autoComplete="off"
            placeholder={hasKey ? 'Paste a new key to replace it' : 'Paste your Gemini API key'}
            value={value}
            onChange={e => setValue(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleSave(); }}
            className="flex-1 bg-slate-100 border border-slate-300 rounded-md py-2 px-3 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
            aria-label="Gemini API key"
          />
          <button onClick={handleSave} className="px-4 py-2 text-sm font-semibold bg-blue-600 text-white rounded-md hover:bg-blue-700">Save</button>
          {hasKey && (
            <button onClick={handleClear} className="px-3 py-2 text-sm font-semibold bg-slate-100 text-slate-700 border border-slate-300 rounded-md hover:bg-slate-200">Clear</button>
          )}
        </div>
      </div>
    </div>
  );
};

const StepCard: React.FC<{step: string; title: string; children: React.ReactNode}> = ({ step, title, children }) => (
    <div className="bg-white rounded-lg p-6 shadow-lg border border-slate-200 border-t-4 border-blue-600">
      <h3 className="text-xl sm:text-2xl font-semibold text-slate-800 mb-5 flex items-center">
        <span className="bg-blue-600 text-white rounded-full h-8 w-8 text-sm font-bold flex items-center justify-center mr-4">{step}</span>
        {title}
      </h3>
      {children}
    </div>
);

const AddStudentForm: React.FC<{ onAddStudent: (name: string, className: string, file: File) => void, setError: (msg: string | null) => void }> = ({ onAddStudent, setError }) => {
  const [name, setName] = useState('');
  const [className, setClassName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const selectedFile = e.target.files[0];
      setFile(selectedFile);
      if (filePreview) {
        URL.revokeObjectURL(filePreview);
      }
      setFilePreview(URL.createObjectURL(selectedFile));
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !className.trim() || !file) {
      setError("Please provide a name, class, and photo to add a student.");
      return;
    }
    onAddStudent(name.trim(), className.trim(), file);
    // Reset form
    setName('');
    setClassName('');
    setFile(null);
    setFilePreview(null);
    if(fileInputRef.current) {
        fileInputRef.current.value = '';
    }
    setError(null);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <input type="text" placeholder="Student Name" value={name} onChange={e => setName(e.target.value)} className="w-full bg-slate-100 border border-slate-300 rounded-md py-2 px-3 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none transition-all" required/>
        <input type="text" placeholder="Class (e.g., Grade 5)" value={className} onChange={e => setClassName(e.target.value)} className="w-full bg-slate-100 border border-slate-300 rounded-md py-2 px-3 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none transition-all" required/>
      </div>
      <div className="flex items-center gap-4">
        <label className="flex-grow flex justify-center items-center px-4 py-3 bg-slate-100 text-slate-700 rounded-lg shadow-sm tracking-wide cursor-pointer border-2 border-dashed border-slate-300 hover:border-blue-500 hover:bg-blue-50 hover:text-blue-700 transition-all duration-300">
          <svg className="w-6 h-6 mr-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>
          <span className="text-sm sm:text-base font-semibold">{file ? 'Change Photo' : 'Select Photo'}</span>
          <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={handleFileChange} />
        </label>
        {filePreview && <img src={filePreview} alt="Preview" className="w-16 h-16 rounded-lg object-cover border-2 border-slate-200"/>}
      </div>
      <button type="submit" className="w-full py-2.5 px-4 font-semibold text-base bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors shadow-sm">
        Add Student
      </button>
    </form>
  )
}

const FileUploadButton: React.FC<React.InputHTMLAttributes<HTMLInputElement> & { text: string }> = ({ text, ...props }) => (
    <label className="w-full flex justify-center items-center px-4 py-3 bg-slate-100 text-slate-700 rounded-lg shadow-sm tracking-wide cursor-pointer border-2 border-dashed border-slate-300 hover:border-blue-500 hover:bg-blue-50 hover:text-blue-700 transition-all duration-300">
      <svg className="w-6 h-6 mr-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
        <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
      </svg>
      <span className="text-sm sm:text-base font-semibold">{text}</span>
      <input type="file" className="hidden" accept="image/*" {...props} />
    </label>
);

const StudentList: React.FC<{ students: Student[], onUpdate: (id: string, field: 'name' | 'className', value: string) => void, onRemove: (id: string) => void }> = ({ students, onUpdate, onRemove }) => (
  <div className="mt-6 space-y-3 max-h-60 overflow-y-auto pr-2">
    <h4 className="text-lg font-semibold text-slate-700 mb-2 border-b pb-2">Current Roster ({students.length})</h4>
    {students.map((student) => (
      <div key={student.id} className="flex items-center gap-3 bg-slate-50 p-2.5 rounded-lg border border-slate-200">
        <img src={student.imageUrl} alt={student.name} className="w-12 h-12 rounded-md object-cover flex-shrink-0" />
        <div className="flex-grow space-y-1">
            <input type="text" value={student.name} onChange={(e) => onUpdate(student.id, 'name', e.target.value)} className="w-full bg-white text-slate-800 border border-slate-300 rounded-md focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none transition-all py-1 px-2 text-sm font-semibold" aria-label={`Student name for ${student.name}`} />
            <input type="text" value={student.className} onChange={(e) => onUpdate(student.id, 'className', e.target.value)} className="w-full bg-white text-slate-600 border border-slate-300 rounded-md focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none transition-all py-1 px-2 text-xs" aria-label={`Class for ${student.name}`} />
        </div>
        <button onClick={() => onRemove(student.id)} className="text-slate-400 hover:text-red-600 p-1.5 rounded-full hover:bg-red-100 transition-colors flex-shrink-0" aria-label={`Remove ${student.name}`}>
           <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
            <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
          </svg>
        </button>
      </div>
    ))}
  </div>
);

const ErrorMessage: React.FC<{ message: string }> = ({ message }) => (
    <div className="bg-red-100 border border-red-300 text-red-800 px-4 py-3 rounded-lg text-center" role="alert">
        <strong className="font-bold block text-lg">An Error Occurred</strong>
        <span className="block mt-1">{message}</span>
    </div>
);

const Spinner: React.FC<{size?: 'sm' | 'md' | 'lg'}> = ({ size = 'md' }) => {
    const sizeClasses = { sm: 'h-5 w-5', md: 'h-8 w-8', lg: 'h-12 w-12' };
    return <div className={`${sizeClasses[size]} border-4 border-slate-200 border-t-blue-600 rounded-full animate-spin`}></div>;
}

const AttendanceResultDisplay: React.FC<{ attendance: AttendanceRecord[], onDownloadCSV: () => void }> = ({ attendance, onDownloadCSV }) => {
    const presentCount = useMemo(() => attendance.filter(r => r.status === AttendanceStatus.Present).length, [attendance]);
    const absentCount = useMemo(() => attendance.filter(r => r.status === AttendanceStatus.Absent).length, [attendance]);
    const reviewCount = useMemo(() => attendance.filter(r => r.status === AttendanceStatus.Review).length, [attendance]);
    const percentage = attendance.length > 0 ? Math.round((presentCount / attendance.length) * 100) : 0;

    const rowStyle = (status: AttendanceStatus) =>
      status === AttendanceStatus.Present
        ? 'bg-green-50 border border-green-200'
        : status === AttendanceStatus.Absent
        ? 'bg-red-50 border border-red-200'
        : 'bg-amber-50 border border-amber-200';

    const badge = (status: AttendanceStatus) =>
      status === AttendanceStatus.Present ? (
        <span className="font-bold text-green-700 flex items-center gap-1.5 text-xs">✅ PRESENT</span>
      ) : status === AttendanceStatus.Absent ? (
        <span className="font-bold text-red-700 flex items-center gap-1.5 text-xs">❌ ABSENT</span>
      ) : (
        <span className="font-bold text-amber-700 flex items-center gap-1.5 text-xs">⚠️ REVIEW</span>
      );

    return (
        <div className="animate-fade-in">
          <div className="flex justify-between items-center mb-4">
            <h3 className="text-lg sm:text-xl font-semibold text-slate-700">Summary ({percentage}% present)</h3>
            <button
              onClick={onDownloadCSV}
              className="flex items-center gap-2 px-3 py-1.5 text-sm font-semibold bg-slate-100 text-blue-700 rounded-md hover:bg-blue-100 border border-slate-300 hover:border-blue-300 transition-colors"
              aria-label="Download attendance report as CSV"
            >
                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M3 17a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm3.293-7.707a1 1 0 011.414 0L9 10.586V3a1 1 0 112 0v7.586l1.293-1.293a1 1 0 111.414 1.414l-3 3a1 1 0 01-1.414 0l-3-3a1 1 0 010-1.414z" clipRule="evenodd" />
                </svg>
              Download CSV
            </button>
          </div>
          <div className={`grid ${reviewCount > 0 ? 'grid-cols-3' : 'grid-cols-2'} gap-4 mb-5 text-center`}>
            <div className="bg-green-100 p-4 rounded-lg border border-green-200">
                <div className="text-3xl font-bold text-green-700">{presentCount}</div>
                <div className="text-sm font-semibold text-slate-600 mt-1">Present</div>
            </div>
            <div className="bg-red-100 p-4 rounded-lg border border-red-200">
                <div className="text-3xl font-bold text-red-700">{absentCount}</div>
                <div className="text-sm font-semibold text-slate-600 mt-1">Absent</div>
            </div>
            {reviewCount > 0 && (
              <div className="bg-amber-100 p-4 rounded-lg border border-amber-200">
                  <div className="text-3xl font-bold text-amber-700">{reviewCount}</div>
                  <div className="text-sm font-semibold text-slate-600 mt-1">Needs Review</div>
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm max-h-48 overflow-y-auto pr-2">
            {attendance.map(record => (
              <div key={record.name} title={record.note} className={`flex items-center justify-between p-2.5 rounded-md ${rowStyle(record.status)}`}>
                <span className="font-medium text-slate-800">{record.name}</span>
                {badge(record.status)}
              </div>
            ))}
          </div>
          {reviewCount > 0 && (
            <p className="mt-3 text-xs text-amber-700">
              Hover over a "Needs Review" student to see why. Please confirm these manually.
            </p>
          )}
        </div>
    );
};

const ClassroomResultDisplay: React.FC<{ imageUrl: string; faces: DetectedFace[] }> = ({ imageUrl, faces }) => (
    <div className="animate-fade-in pt-4">
        <h3 className="text-lg sm:text-xl font-semibold mb-3 text-center text-slate-700">Detection Results</h3>
        <div className="relative rounded-lg overflow-hidden shadow-md border border-slate-200">
            <img src={imageUrl} alt="Classroom with detections" className="w-full h-auto" />
            {faces.map((face, index) => {
                const isKnown = face.name !== 'Unknown';
                const color = isKnown ? 'border-blue-500' : 'border-yellow-500';
                const textColor = isKnown ? 'text-white' : 'text-slate-900';
                const bgColor = isKnown ? 'bg-blue-600/90' : 'bg-yellow-400/90';

                return (
                    <div
                        key={index}
                        className={`absolute border-2 ${color} rounded-sm`}
                        style={{
                            top: `${face.box.top * 100}%`,
                            left: `${face.box.left * 100}%`,
                            width: `${(face.box.right - face.box.left) * 100}%`,
                            height: `${(face.box.bottom - face.box.top) * 100}%`,
                        }}
                    >
                        <span className={`absolute -top-6 left-0 text-xs font-bold px-1.5 py-0.5 rounded ${bgColor} ${textColor}`}>
                            {face.name}
                        </span>
                    </div>
                );
            })}
        </div>
    </div>
);

const ResultsPlaceholder: React.FC = () => (
    <div className="flex-grow flex flex-col items-center justify-center text-center text-slate-400 animate-fade-in">
        <svg xmlns="http://www.w3.org/2000/svg" className="h-20 w-20 mb-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
        <h3 className="text-xl font-semibold text-slate-500">Your attendance report will appear here.</h3>
        <p className="mt-2 max-w-sm">Complete the steps on the left to analyze your classroom photo and generate the report.</p>
    </div>
);

export default App;
