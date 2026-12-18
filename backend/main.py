from datetime import date, datetime, timedelta
import json
import os
import re
import secrets
import urllib.request
from typing import List, Optional

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sqlalchemy import (
    Boolean,
    Column,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    create_engine,
    func,
    text,
)
from sqlalchemy.orm import Session, declarative_base, relationship, sessionmaker


def normalize_database_url(raw_url: Optional[str]) -> str:
    url = (raw_url or "").strip()
    if not url:
        return "sqlite:///./coaching_erp.db"
    if url.startswith("postgres://"):
        return "postgresql+psycopg2://" + url[len("postgres://") :]
    if url.startswith("postgresql+psycopg://"):
        return "postgresql+psycopg2://" + url[len("postgresql+psycopg://") :]
    if url.startswith("postgresql://") and "+psycopg2" not in url:
        return "postgresql+psycopg2://" + url[len("postgresql://") :]
    return url


DATABASE_URL = normalize_database_url(os.getenv("DATABASE_URL"))
DEV_OTP = os.getenv("DEV_OTP", "1234")
INSTITUTE_NAME = os.getenv("INSTITUTE_NAME", "Elevate Coaching Classes")
DEFAULT_UPI_ID = os.getenv("DEFAULT_UPI_ID", "elevateclasses@okaxis")

DEFAULT_TEACHERS = [
    ("9665709076", "Prasad Gadekar Sir"),
    ("9960766003", "Elevate Teacher 2"),
    ("9637162674", "Elevate Teacher 3"),
]

# Temporary OTP store: { "9665709076": {"otp": "4821", "expires_at": datetime} }
OTP_STORE = {}


def generate_otp(phone: str, ttl_minutes: int = 5) -> str:
    code = f"{secrets.randbelow(9000) + 1000}"  # Random 4-digit code (1000–9999)
    OTP_STORE[phone] = {
        "otp": code,
        "expires_at": datetime.utcnow() + timedelta(minutes=ttl_minutes),
    }
    return code


engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {},
    pool_pre_ping=True,
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
Base = declarative_base()


def normalize_phone(raw: str) -> str:
    digits = re.sub(r"\D", "", raw or "")
    return digits[-10:] if len(digits) >= 10 else digits


def current_month_str() -> str:
    return date.today().strftime("%Y-%m")


def notify_parent_whatsapp(phone: str, message: str) -> bool:
    digits = normalize_phone(phone)
    token = os.getenv("WHATSAPP_TOKEN", "").strip()
    phone_id = os.getenv("WHATSAPP_PHONE_ID", "").strip()
    if not digits or not token or not phone_id:
        print(f"[NOTIFY-DEV] to=91{digits} msg={message}")
        return False

    payload = json.dumps(
        {
            "messaging_product": "whatsapp",
            "to": f"91{digits}",
            "type": "text",
            "text": {"body": message},
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        f"https://graph.facebook.com/v21.0/{phone_id}/messages",
        data=payload,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            print(f"[NOTIFY-OK] to=91{digits} status={resp.status}")
            return True
    except Exception as exc:
        print(f"[NOTIFY-ERR] to=91{digits} err={exc}")
        return False


# ==================== MODELS ====================
class Teacher(Base):
    __tablename__ = "teachers"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    phone = Column(String, unique=True, index=True, nullable=False)
    upi_id = Column(String, default=DEFAULT_UPI_ID)
    created_at = Column(DateTime, default=datetime.utcnow)


class Batch(Base):
    __tablename__ = "batches"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, nullable=False)
    timing = Column(String, default="4:00 PM - 6:00 PM")
    monthly_fee = Column(Integer, default=1500)
    teacher_id = Column(Integer, ForeignKey("teachers.id"), nullable=True)
    students = relationship("Student", back_populates="batch", cascade="all, delete-orphan")


class Student(Base):
    __tablename__ = "students"
    id = Column(Integer, primary_key=True, index=True)
    batch_id = Column(Integer, ForeignKey("batches.id"), nullable=False, index=True)
    roll_no = Column(Integer, nullable=True)
    name = Column(String, nullable=False, index=True)
    parent_name = Column(String, nullable=False)
    parent_whatsapp = Column(String, nullable=False, index=True)
    batch = relationship("Batch", back_populates="students")


class AttendanceRecord(Base):
    __tablename__ = "attendance"
    __table_args__ = (UniqueConstraint("student_id", "date", name="uq_student_date"),)
    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False, index=True)
    batch_id = Column(Integer, ForeignKey("batches.id"), nullable=True, index=True)
    date = Column(Date, nullable=False, index=True)
    status = Column(String, nullable=False)  # PRESENT | ABSENT
    notified_parent = Column(Boolean, default=False)


class MarkRecord(Base):
    __tablename__ = "marks"
    __table_args__ = (UniqueConstraint("student_id", "test_name", name="uq_student_test"),)
    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False, index=True)
    test_name = Column(String, nullable=False, index=True)
    marks_obtained = Column(Integer, nullable=False)
    max_marks = Column(Integer, default=50)
    test_date = Column(Date, default=date.today)


class FeeRecord(Base):
    __tablename__ = "fees"
    __table_args__ = (UniqueConstraint("student_id", "month", name="uq_student_month"),)
    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False, index=True)
    month = Column(String, nullable=False, index=True)  # YYYY-MM
    amount = Column(Integer, nullable=False)
    due_date = Column(String, default="10th")
    status = Column(String, default="PENDING")  # PENDING | PAID
    payment_mode = Column(String, nullable=True)
    paid_at = Column(DateTime, nullable=True)


def ensure_sqlite_columns() -> None:
    if not DATABASE_URL.startswith("sqlite"):
        return
    with engine.begin() as conn:
        teacher_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(teachers)"))}
        if teacher_cols and "upi_id" not in teacher_cols:
            conn.execute(text("ALTER TABLE teachers ADD COLUMN upi_id VARCHAR DEFAULT 'elevateclasses@okaxis'"))
        if teacher_cols and "created_at" not in teacher_cols:
            conn.execute(text("ALTER TABLE teachers ADD COLUMN created_at DATETIME"))

        student_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(students)"))}
        if student_cols and "roll_no" not in student_cols:
            conn.execute(text("ALTER TABLE students ADD COLUMN roll_no INTEGER"))

        att_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(attendance)"))}
        if att_cols and "batch_id" not in att_cols:
            conn.execute(text("ALTER TABLE attendance ADD COLUMN batch_id INTEGER"))
        if att_cols and "notified_parent" not in att_cols:
            conn.execute(text("ALTER TABLE attendance ADD COLUMN notified_parent BOOLEAN DEFAULT 0"))

        fee_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(fees)"))}
        if fee_cols and "due_date" not in fee_cols:
            conn.execute(text("ALTER TABLE fees ADD COLUMN due_date VARCHAR DEFAULT '10th'"))
        if fee_cols and "payment_mode" not in fee_cols:
            conn.execute(text("ALTER TABLE fees ADD COLUMN payment_mode VARCHAR"))
        if fee_cols and "paid_at" not in fee_cols:
            conn.execute(text("ALTER TABLE fees ADD COLUMN paid_at DATETIME"))

        batch_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(batches)"))}
        if batch_cols and "teacher_id" not in batch_cols:
            conn.execute(text("ALTER TABLE batches ADD COLUMN teacher_id INTEGER"))


def ensure_schema_columns() -> None:
    if DATABASE_URL.startswith("sqlite"):
        ensure_sqlite_columns()
        return

    statements = [
        "ALTER TABLE teachers ADD COLUMN IF NOT EXISTS upi_id VARCHAR DEFAULT 'elevateclasses@okaxis'",
        "ALTER TABLE teachers ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
        "ALTER TABLE batches ADD COLUMN IF NOT EXISTS teacher_id INTEGER",
        "ALTER TABLE students ADD COLUMN IF NOT EXISTS roll_no INTEGER",
        "ALTER TABLE attendance ADD COLUMN IF NOT EXISTS batch_id INTEGER",
        "ALTER TABLE attendance ALTER COLUMN batch_id DROP NOT NULL",
        "ALTER TABLE attendance ADD COLUMN IF NOT EXISTS notified_parent BOOLEAN DEFAULT FALSE",
        """
        UPDATE attendance a
        SET batch_id = s.batch_id
        FROM students s
        WHERE a.student_id = s.id AND a.batch_id IS NULL
        """,
        "ALTER TABLE fees ADD COLUMN IF NOT EXISTS due_date VARCHAR DEFAULT '10th'",
        "ALTER TABLE fees ADD COLUMN IF NOT EXISTS payment_mode VARCHAR",
        "ALTER TABLE fees ADD COLUMN IF NOT EXISTS paid_at TIMESTAMP",
    ]
    for stmt in statements:
        try:
            with engine.begin() as conn:
                conn.execute(text(stmt))
        except Exception as exc:
            print(f"[MIGRATION-WARN] {stmt} -> {exc}")


def seed_defaults(db: Session) -> None:
    for phone, name in DEFAULT_TEACHERS:
        existing = db.query(Teacher).filter(Teacher.phone == phone).first()
        if not existing:
            db.add(Teacher(name=name, phone=phone, upi_id=DEFAULT_UPI_ID))
    db.commit()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# ==================== SCHEMAS ====================
class OTPRequest(BaseModel):
    phone: str


class OTPVerify(BaseModel):
    phone: str
    otp: str


class BatchCreate(BaseModel):
    name: str
    timing: str = "4:00 PM - 6:00 PM"
    monthly_fee: int = 1500
    teacher_id: Optional[int] = None


class StudentCreate(BaseModel):
    batch_id: int
    roll_no: Optional[int] = None
    name: str
    parent_name: str
    parent_whatsapp: str


class AttendanceItem(BaseModel):
    student_id: int
    status: str


class AttendanceBulkCreate(BaseModel):
    batch_id: int
    date: date
    records: List[AttendanceItem]


class MarkItem(BaseModel):
    student_id: int
    marks_obtained: int


class MarksBulkCreate(BaseModel):
    batch_id: int
    test_name: str = "Unit Test 1"
    max_marks: int = 50
    test_date: Optional[date] = None
    records: List[MarkItem]


class FeePayRequest(BaseModel):
    student_id: int
    month: str
    amount: int
    payment_mode: str = "UPI"


class AccountUpdate(BaseModel):
    teacher_id: Optional[int] = None
    name: str
    phone: str
    upi_id: str = DEFAULT_UPI_ID


# ==================== APP ====================
app = FastAPI(title="Elevate Coaching Classes ERP")

extra_origins = [
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5500",
        "http://localhost:5500",
        "http://127.0.0.1:8000",
        "http://localhost:8000",
        "https://coaching-erp-silk.vercel.app",
        *extra_origins,
    ],
    allow_origin_regex=r"https://.*\.vercel\.app$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup():
    Base.metadata.create_all(bind=engine)
    ensure_schema_columns()
    db = SessionLocal()
    try:
        seed_defaults(db)
    finally:
        db.close()


@app.get("/")
def root_health():
    return {"status": "ok", "service": "elevate-coaching-api"}


def ensure_fee_row(db: Session, student: Student, month_str: str) -> FeeRecord:
    fee = (
        db.query(FeeRecord)
        .filter(FeeRecord.student_id == student.id, FeeRecord.month == month_str)
        .first()
    )
    if not fee:
        amount = student.batch.monthly_fee if student.batch else 1500
        fee = FeeRecord(
            student_id=student.id,
            month=month_str,
            amount=amount,
            due_date="10th",
            status="PENDING",
        )
        db.add(fee)
        db.flush()
    return fee


# ==================== AUTH ====================
@app.post("/api/auth/request-otp")
def request_otp(payload: OTPRequest, db: Session = Depends(get_db)):
    phone = normalize_phone(payload.phone)
    if len(phone) != 10:
        raise HTTPException(status_code=400, detail="Enter a valid 10-digit phone number.")

    teacher = db.query(Teacher).filter(Teacher.phone == phone).first()
    if teacher:
        code = generate_otp(phone)
        return {"ok": True, "detected_role": "teacher", "dev_otp": code}

    children = db.query(Student).filter(Student.parent_whatsapp == phone).all()
    if children:
        code = generate_otp(phone)
        return {"ok": True, "detected_role": "parent", "dev_otp": code}

    raise HTTPException(
        status_code=404,
        detail="Number not registered. Ask your coaching class to add it.",
    )


@app.post("/api/auth/verify-otp")
def verify_otp(payload: OTPVerify, db: Session = Depends(get_db)):
    phone = normalize_phone(payload.phone)
    entry = OTP_STORE.get(phone)

    if not entry:
        raise HTTPException(status_code=401, detail="Please request a new OTP first.")
    if datetime.utcnow() > entry["expires_at"]:
        OTP_STORE.pop(phone, None)
        raise HTTPException(status_code=401, detail="OTP expired. Request a new one.")
    if payload.otp.strip() != entry["otp"]:
        raise HTTPException(status_code=401, detail="Invalid OTP.")

    # Clear OTP once used so the same code cannot be reused
    OTP_STORE.pop(phone, None)

    teacher = db.query(Teacher).filter(Teacher.phone == phone).first()
    if teacher:
        return {
            "role": "teacher",
            "user": {
                "id": teacher.id,
                "name": teacher.name,
                "phone": teacher.phone,
                "upi_id": teacher.upi_id,
            },
        }

    children = db.query(Student).filter(Student.parent_whatsapp == phone).all()
    if children:
        return {
            "role": "parent",
            "phone": phone,
            "children": [
                {
                    "id": c.id,
                    "name": c.name,
                    "roll_no": c.roll_no,
                    "batch_id": c.batch_id,
                    "batch_name": c.batch.name if c.batch else "",
                }
                for c in children
            ],
        }

    raise HTTPException(status_code=404, detail="No account found for this number.")


# ==================== TEACHER DASHBOARD & ACCOUNT ====================
@app.get("/api/teacher/dashboard")
def teacher_dashboard(
    teacher_id: Optional[int] = Query(default=None),
    db: Session = Depends(get_db),
):
    teacher = db.query(Teacher).filter(Teacher.id == teacher_id).first() if teacher_id else None
    if not teacher:
        teacher = db.query(Teacher).order_by(Teacher.id.asc()).first()

    batches = db.query(Batch).order_by(Batch.id.asc()).all()
    today_str = date.today()
    month_str = current_month_str()

    students = db.query(Student).all()
    for s in students:
        ensure_fee_row(db, s, month_str)
    db.commit()

    absent_today = (
        db.query(func.count(AttendanceRecord.id))
        .filter(AttendanceRecord.date == today_str, AttendanceRecord.status == "ABSENT")
        .scalar()
        or 0
    )

    fees_collected = (
        db.query(func.coalesce(func.sum(FeeRecord.amount), 0))
        .filter(FeeRecord.month == month_str, FeeRecord.status == "PAID")
        .scalar()
        or 0
    )
    fees_pending = (
        db.query(func.coalesce(func.sum(FeeRecord.amount), 0))
        .filter(FeeRecord.month == month_str, FeeRecord.status != "PAID")
        .scalar()
        or 0
    )

    return {
        "teacher_id": teacher.id if teacher else None,
        "teacher_name": teacher.name if teacher else "Elevate Teacher",
        "teacher_phone": teacher.phone if teacher else "",
        "upi_id": teacher.upi_id if teacher else DEFAULT_UPI_ID,
        "batches_count": len(batches),
        "absent_today": absent_today,
        "fees_collected_month": int(fees_collected),
        "fees_pending_month": int(fees_pending),
        "batches": [
            {
                "id": b.id,
                "name": b.name,
                "timing": b.timing,
                "monthly_fee": b.monthly_fee,
                "student_count": len(b.students),
            }
            for b in batches
        ],
    }


@app.put("/api/account")
def update_account(payload: AccountUpdate, db: Session = Depends(get_db)):
    phone = normalize_phone(payload.phone)
    if len(phone) != 10:
        raise HTTPException(status_code=400, detail="Enter a valid 10-digit mobile number.")

    teacher = (
        db.query(Teacher).filter(Teacher.id == payload.teacher_id).first()
        if payload.teacher_id
        else db.query(Teacher).order_by(Teacher.id.asc()).first()
    )
    if not teacher:
        raise HTTPException(status_code=404, detail="Teacher not found.")

    teacher.name = payload.name.strip() or teacher.name
    teacher.phone = phone
    teacher.upi_id = payload.upi_id.strip() or DEFAULT_UPI_ID
    db.commit()
    return {
        "ok": True,
        "id": teacher.id,
        "name": teacher.name,
        "phone": teacher.phone,
        "upi_id": teacher.upi_id,
    }


# ==================== BATCHES & STUDENTS ====================
@app.post("/api/batches")
def create_batch(payload: BatchCreate, db: Session = Depends(get_db)):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Batch name is required.")
    if db.query(Batch).filter(func.lower(Batch.name) == name.lower()).first():
        raise HTTPException(status_code=400, detail="Batch already exists.")

    batch = Batch(
        name=name,
        timing=payload.timing.strip() or "4:00 PM - 6:00 PM",
        monthly_fee=max(100, int(payload.monthly_fee)),
        teacher_id=payload.teacher_id,
    )
    db.add(batch)
    db.commit()
    db.refresh(batch)
    return {
        "id": batch.id,
        "name": batch.name,
        "timing": batch.timing,
        "monthly_fee": batch.monthly_fee,
    }


@app.get("/api/students")
def list_students(
    batch_id: Optional[int] = None,
    search: Optional[str] = None,
    db: Session = Depends(get_db),
):
    q = db.query(Student)
    if batch_id:
        q = q.filter(Student.batch_id == batch_id)
    if search:
        term = f"%{search.strip()}%"
        q = q.filter(Student.name.ilike(term))

    students = q.order_by(Student.roll_no.asc(), Student.id.asc()).all()
    out = []
    for s in students:
        att_rows = db.query(AttendanceRecord).filter(AttendanceRecord.student_id == s.id).all()
        pct = (
            round(sum(1 for r in att_rows if r.status == "PRESENT") * 100 / len(att_rows))
            if att_rows
            else 100
        )
        out.append(
            {
                "id": s.id,
                "batch_id": s.batch_id,
                "batch_name": s.batch.name if s.batch else "",
                "roll_no": s.roll_no,
                "name": s.name,
                "parent_name": s.parent_name,
                "parent_whatsapp": s.parent_whatsapp,
                "attendance_pct": pct,
            }
        )
    return out


@app.post("/api/students")
def create_student(payload: StudentCreate, db: Session = Depends(get_db)):
    batch = db.query(Batch).filter(Batch.id == payload.batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found.")

    phone = normalize_phone(payload.parent_whatsapp)
    if len(phone) != 10:
        raise HTTPException(status_code=400, detail="Parent WhatsApp must be 10 digits.")

    roll_no = payload.roll_no
    if not roll_no:
        max_roll = (
            db.query(func.coalesce(func.max(Student.roll_no), 0))
            .filter(Student.batch_id == batch.id)
            .scalar()
            or 0
        )
        roll_no = int(max_roll) + 1

    student = Student(
        batch_id=batch.id,
        roll_no=roll_no,
        name=payload.name.strip(),
        parent_name=payload.parent_name.strip(),
        parent_whatsapp=phone,
    )
    db.add(student)
    db.flush()
    ensure_fee_row(db, student, current_month_str())
    db.commit()
    db.refresh(student)

    return {
        "id": student.id,
        "batch_id": student.batch_id,
        "roll_no": student.roll_no,
        "name": student.name,
        "parent_name": student.parent_name,
        "parent_whatsapp": student.parent_whatsapp,
    }


class BatchUpdate(BaseModel):
    name: str
    timing: str = "4:00 PM - 6:00 PM"
    monthly_fee: int = 1500


class StudentUpdate(BaseModel):
    batch_id: int
    roll_no: Optional[int] = None
    name: str
    parent_name: str
    parent_whatsapp: str


@app.put("/api/batches/{batch_id}")
def update_batch(batch_id: int, payload: BatchUpdate, db: Session = Depends(get_db)):
    batch = db.query(Batch).filter(Batch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found.")

    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Batch name is required.")

    dup = (
        db.query(Batch)
        .filter(func.lower(Batch.name) == name.lower(), Batch.id != batch_id)
        .first()
    )
    if dup:
        raise HTTPException(status_code=400, detail="Another batch already has this name.")

    batch.name = name
    batch.timing = payload.timing.strip() or batch.timing
    batch.monthly_fee = max(100, int(payload.monthly_fee))
    db.commit()
    return {"ok": True, "id": batch.id, "name": batch.name}


@app.delete("/api/batches/{batch_id}")
def delete_batch(batch_id: int, db: Session = Depends(get_db)):
    batch = db.query(Batch).filter(Batch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found.")

    student_ids = [s.id for s in batch.students]
    if student_ids:
        db.query(AttendanceRecord).filter(AttendanceRecord.student_id.in_(student_ids)).delete(synchronize_session=False)
        db.query(MarkRecord).filter(MarkRecord.student_id.in_(student_ids)).delete(synchronize_session=False)
        db.query(FeeRecord).filter(FeeRecord.student_id.in_(student_ids)).delete(synchronize_session=False)
    db.query(AttendanceRecord).filter(AttendanceRecord.batch_id == batch_id).delete(synchronize_session=False)

    db.delete(batch)
    db.commit()
    return {"ok": True, "deleted_batch_id": batch_id}


@app.put("/api/students/{student_id}")
def update_student(student_id: int, payload: StudentUpdate, db: Session = Depends(get_db)):
    student = db.query(Student).filter(Student.id == student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found.")

    phone = normalize_phone(payload.parent_whatsapp)
    if len(phone) != 10:
        raise HTTPException(status_code=400, detail="Parent WhatsApp must be 10 digits.")

    student.batch_id = payload.batch_id
    student.roll_no = payload.roll_no
    student.name = payload.name.strip() or student.name
    student.parent_name = payload.parent_name.strip() or student.parent_name
    student.parent_whatsapp = phone
    db.commit()
    return {"ok": True, "id": student.id}


@app.delete("/api/students/{student_id}")
def delete_student(student_id: int, db: Session = Depends(get_db)):
    student = db.query(Student).filter(Student.id == student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found.")

    db.query(AttendanceRecord).filter(AttendanceRecord.student_id == student_id).delete(synchronize_session=False)
    db.query(MarkRecord).filter(MarkRecord.student_id == student_id).delete(synchronize_session=False)
    db.query(FeeRecord).filter(FeeRecord.student_id == student_id).delete(synchronize_session=False)
    db.delete(student)
    db.commit()
    return {"ok": True, "deleted_student_id": student_id}

# ==================== ATTENDANCE ====================
@app.get("/api/attendance")
def get_attendance(
    batch_id: int,
    att_date: Optional[date] = None,
    db: Session = Depends(get_db),
):
    target_date = att_date or date.today()
    students = (
        db.query(Student)
        .filter(Student.batch_id == batch_id)
        .order_by(Student.roll_no.asc(), Student.id.asc())
        .all()
    )
    rows = []
    for s in students:
        rec = (
            db.query(AttendanceRecord)
            .filter(AttendanceRecord.student_id == s.id, AttendanceRecord.date == target_date)
            .first()
        )
        rows.append(
            {
                "student_id": s.id,
                "name": s.name,
                "roll_no": s.roll_no,
                "parent_whatsapp": s.parent_whatsapp,
                "status": rec.status if rec else "PRESENT",
            }
        )
    return rows


@app.post("/api/attendance/bulk")
def save_attendance_bulk(payload: AttendanceBulkCreate, db: Session = Depends(get_db)):
    saved = 0
    absent_students = []

    for item in payload.records:
        status_val = item.status.upper()
        if status_val not in ("PRESENT", "ABSENT"):
            continue
        student = db.query(Student).filter(Student.id == item.student_id).first()
        if not student:
            continue

        batch_id_val = payload.batch_id or student.batch_id
        rec = (
            db.query(AttendanceRecord)
            .filter(AttendanceRecord.student_id == student.id, AttendanceRecord.date == payload.date)
            .first()
        )
        if not rec:
            rec = AttendanceRecord(
                student_id=student.id,
                batch_id=batch_id_val,
                date=payload.date,
                status=status_val,
            )
            db.add(rec)
        else:
            if rec.batch_id is None:
                rec.batch_id = batch_id_val
            rec.status = status_val

        if status_val == "ABSENT":
            sent = notify_parent_whatsapp(
                student.parent_whatsapp,
                f"{INSTITUTE_NAME}: {student.name} was ABSENT on {payload.date.isoformat()}.",
            )
            rec.notified_parent = sent
            absent_students.append({"id": student.id, "name": student.name, "notified": sent})
        saved += 1

    db.commit()
    return {"saved": saved, "absent_students": absent_students}


# ==================== MARKS ====================
@app.get("/api/marks")
def get_marks(
    batch_id: int,
    test_name: str = "Unit Test 1",
    db: Session = Depends(get_db),
):
    students = (
        db.query(Student)
        .filter(Student.batch_id == batch_id)
        .order_by(Student.roll_no.asc(), Student.id.asc())
        .all()
    )
    max_marks = 50
    out = []
    for s in students:
        rec = (
            db.query(MarkRecord)
            .filter(MarkRecord.student_id == s.id, MarkRecord.test_name == test_name)
            .first()
        )
        if rec and rec.max_marks:
            max_marks = rec.max_marks
        out.append(
            {
                "student_id": s.id,
                "name": s.name,
                "roll_no": s.roll_no,
                "marks_obtained": rec.marks_obtained if rec else None,
            }
        )
    return {"batch_id": batch_id, "test_name": test_name, "max_marks": max_marks, "students": out}


@app.post("/api/marks/bulk")
def save_marks_bulk(payload: MarksBulkCreate, db: Session = Depends(get_db)):
    saved = 0
    notified = 0
    test_dt = payload.test_date or date.today()

    for item in payload.records:
        student = db.query(Student).filter(Student.id == item.student_id).first()
        if not student:
            continue

        rec = (
            db.query(MarkRecord)
            .filter(MarkRecord.student_id == student.id, MarkRecord.test_name == payload.test_name)
            .first()
        )
        if not rec:
            rec = MarkRecord(
                student_id=student.id,
                test_name=payload.test_name,
                marks_obtained=int(item.marks_obtained),
                max_marks=int(payload.max_marks),
                test_date=test_dt,
            )
            db.add(rec)
        else:
            rec.marks_obtained = int(item.marks_obtained)
            rec.max_marks = int(payload.max_marks)
            rec.test_date = test_dt

        if notify_parent_whatsapp(
            student.parent_whatsapp,
            f"{INSTITUTE_NAME}: {student.name} scored {rec.marks_obtained}/{rec.max_marks} in {payload.test_name}.",
        ):
            notified += 1
        saved += 1

    db.commit()
    return {"saved": saved, "notified_parents": notified}


# ==================== FEES ====================
@app.get("/api/fees")
def get_fees(batch_id: int, month: str, db: Session = Depends(get_db)):
    students = (
        db.query(Student)
        .filter(Student.batch_id == batch_id)
        .order_by(Student.roll_no.asc(), Student.id.asc())
        .all()
    )
    collected = 0
    pending = 0
    rows = []
    for s in students:
        fee = ensure_fee_row(db, s, month)
        if fee.status == "PAID":
            collected += fee.amount
        else:
            pending += fee.amount
        rows.append(
            {
                "student_id": s.id,
                "name": s.name,
                "amount": fee.amount,
                "due_date": fee.due_date or "10th",
                "status": fee.status,
            }
        )
    db.commit()
    return {
        "batch_id": batch_id,
        "month": month,
        "collected": collected,
        "pending": pending,
        "students": rows,
    }


@app.post("/api/fees/pay")
def pay_fee(payload: FeePayRequest, db: Session = Depends(get_db)):
    student = db.query(Student).filter(Student.id == payload.student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found.")

    fee = ensure_fee_row(db, student, payload.month)
    fee.amount = int(payload.amount)
    fee.status = "PAID"
    fee.payment_mode = payload.payment_mode
    fee.paid_at = datetime.utcnow()
    db.commit()
    return {"ok": True}


# ==================== PARENT DASHBOARD ====================
@app.get("/api/parent/dashboard/{student_id}")
def parent_dashboard(student_id: int, db: Session = Depends(get_db)):
    student = db.query(Student).filter(Student.id == student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found.")

    att_rows = (
        db.query(AttendanceRecord)
        .filter(AttendanceRecord.student_id == student.id)
        .order_by(AttendanceRecord.date.desc())
        .limit(30)
        .all()
    )
    pct = (
        round(sum(1 for r in att_rows if r.status == "PRESENT") * 100 / len(att_rows))
        if att_rows
        else 100
    )
    last_absent = next((r.date.isoformat() for r in att_rows if r.status == "ABSENT"), None)

    marks_rows = (
        db.query(MarkRecord)
        .filter(MarkRecord.student_id == student.id)
        .order_by(MarkRecord.test_date.desc(), MarkRecord.id.desc())
        .limit(10)
        .all()
    )

    month_str = current_month_str()
    current_fee = ensure_fee_row(db, student, month_str)
    fee_history = (
        db.query(FeeRecord)
        .filter(FeeRecord.student_id == student.id)
        .order_by(FeeRecord.month.desc())
        .limit(12)
        .all()
    )
    db.commit()

    teacher = (
        db.query(Teacher).filter(Teacher.id == student.batch.teacher_id).first()
        if student.batch and student.batch.teacher_id
        else db.query(Teacher).order_by(Teacher.id.asc()).first()
    )

    return {
        "institute_name": INSTITUTE_NAME,
        "upi_id": teacher.upi_id if teacher else DEFAULT_UPI_ID,
        "student": {
            "id": student.id,
            "name": student.name,
            "roll_no": student.roll_no,
            "batch_name": student.batch.name if student.batch else "",
        },
        "attendance_pct": pct,
        "last_absent_date": last_absent,
        "attendance_history": [{"date": r.date.isoformat(), "status": r.status} for r in att_rows],
        "latest_marks": [
            {
                "test_name": m.test_name,
                "marks_obtained": m.marks_obtained,
                "max_marks": m.max_marks,
                "date": m.test_date.isoformat() if m.test_date else "",
            }
            for m in marks_rows
        ],
        "current_fee": {
            "month": current_fee.month,
            "amount": current_fee.amount,
            "due_date": current_fee.due_date or "10th",
            "status": current_fee.status,
        },
        "fee_history": [
            {"month": f.month, "amount": f.amount, "status": f.status} for f in fee_history
        ],
    }