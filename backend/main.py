from fastapi import FastAPI, Depends, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import List, Optional
from datetime import date
from urllib.parse import quote

import models
from database import engine, get_db

models.Base.metadata.create_all(bind=engine)

app = FastAPI(title="Elevate Coaching Classes Micro-ERP API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_or_create_settings(db: Session) -> models.Setting:
    setting = db.query(models.Setting).first()
    if not setting:
        setting = models.Setting(
            institute_name="Elevate Coaching Classes",
            upi_id="elevateclasses@okaxis",
            pin="1234",
        )
        db.add(setting)
        db.commit()
        db.refresh(setting)
    return setting


def create_whatsapp_link(phone: str, message: str) -> str:
    clean_phone = "".join(filter(str.isdigit, phone))
    if len(clean_phone) == 10:
        clean_phone = "91" + clean_phone
    return f"https://wa.me/{clean_phone}?text={quote(message)}"


# --- Schemas ---
class PinVerify(BaseModel):
    pin: str


class SettingsUpdate(BaseModel):
    institute_name: str
    upi_id: str
    pin: str


class BatchCreate(BaseModel):
    name: str
    timing: str
    monthly_fee: int


class BatchUpdate(BaseModel):
    name: str
    timing: str
    monthly_fee: int


class StudentCreate(BaseModel):
    batch_id: int
    name: str
    parent_name: str
    parent_whatsapp: str


class StudentUpdate(BaseModel):
    name: str
    parent_name: str
    parent_whatsapp: str
    batch_id: Optional[int] = None


class BulkStudentItem(BaseModel):
    name: str
    parent_name: str
    parent_whatsapp: str


class BulkStudentImport(BaseModel):
    batch_id: int
    students: List[BulkStudentItem]


class AttendanceSubmit(BaseModel):
    batch_id: int
    attendance_date: Optional[date] = None
    absent_student_ids: List[int]


class FeePay(BaseModel):
    month: str
    payment_mode: str = "UPI"


class StudentScoreInput(BaseModel):
    student_id: int
    marks_obtained: int


class TestBroadcastSubmit(BaseModel):
    batch_id: int
    test_name: str
    max_marks: int
    scores: List[StudentScoreInput]


# --- Routes ---
@app.get("/")
def home():
    return {"message": "Elevate Coaching Classes Micro-ERP API running"}


@app.post("/auth/verify-pin")
def verify_pin(data: PinVerify, db: Session = Depends(get_db)):
    setting = get_or_create_settings(db)
    if data.pin != setting.pin:
        raise HTTPException(status_code=401, detail="Invalid PIN")
    return {
        "authenticated": True,
        "institute_name": setting.institute_name,
        "upi_id": setting.upi_id,
    }


@app.get("/settings")
def read_settings(db: Session = Depends(get_db)):
    setting = get_or_create_settings(db)
    return {
        "institute_name": setting.institute_name,
        "upi_id": setting.upi_id,
        "pin": setting.pin,
    }


@app.put("/settings")
def update_settings(data: SettingsUpdate, db: Session = Depends(get_db)):
    setting = get_or_create_settings(db)
    setting.institute_name = data.institute_name.strip()
    setting.upi_id = data.upi_id.strip()
    setting.pin = data.pin.strip()
    db.commit()
    db.refresh(setting)
    return {"message": "Settings updated", "institute_name": setting.institute_name}


# Batches (Create, Read, Update, Delete)
@app.post("/batches")
def create_batch(batch: BatchCreate, db: Session = Depends(get_db)):
    new_batch = models.Batch(
        name=batch.name.strip(),
        timing=batch.timing.strip(),
        monthly_fee=batch.monthly_fee,
    )
    db.add(new_batch)
    db.commit()
    db.refresh(new_batch)
    return new_batch


@app.get("/batches")
def get_batches(db: Session = Depends(get_db)):
    return db.query(models.Batch).all()


@app.put("/batches/{batch_id}")
def update_batch(batch_id: int, data: BatchUpdate, db: Session = Depends(get_db)):
    batch = db.query(models.Batch).filter(models.Batch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    batch.name = data.name.strip()
    batch.timing = data.timing.strip()
    batch.monthly_fee = data.monthly_fee
    db.commit()
    db.refresh(batch)
    return batch


@app.delete("/batches/{batch_id}")
def delete_batch(batch_id: int, db: Session = Depends(get_db)):
    batch = db.query(models.Batch).filter(models.Batch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    student_ids = [
        s.id for s in db.query(models.Student).filter(models.Student.batch_id == batch_id).all()
    ]
    if student_ids:
        db.query(models.Attendance).filter(models.Attendance.student_id.in_(student_ids)).delete(
            synchronize_session=False
        )
        db.query(models.Fee).filter(models.Fee.student_id.in_(student_ids)).delete(
            synchronize_session=False
        )
        db.query(models.TestScore).filter(models.TestScore.student_id.in_(student_ids)).delete(
            synchronize_session=False
        )
        db.query(models.Student).filter(models.Student.batch_id == batch_id).delete(
            synchronize_session=False
        )

    db.query(models.Attendance).filter(models.Attendance.batch_id == batch_id).delete(
        synchronize_session=False
    )
    db.query(models.TestScore).filter(models.TestScore.batch_id == batch_id).delete(
        synchronize_session=False
    )
    db.delete(batch)
    db.commit()
    return {"message": "Batch deleted"}


# Students (Create, Read, Update, Delete, Bulk Import)
@app.post("/students")
def add_student(student: StudentCreate, db: Session = Depends(get_db)):
    batch = db.query(models.Batch).filter(models.Batch.id == student.batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    new_student = models.Student(
        batch_id=student.batch_id,
        name=student.name.strip(),
        parent_name=student.parent_name.strip(),
        parent_whatsapp=student.parent_whatsapp.strip(),
    )
    db.add(new_student)
    db.commit()
    db.refresh(new_student)
    return new_student


@app.post("/students/bulk")
def bulk_add_students(data: BulkStudentImport, db: Session = Depends(get_db)):
    batch = db.query(models.Batch).filter(models.Batch.id == data.batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    added = 0
    for item in data.students:
        name = item.name.strip()
        parent_name = item.parent_name.strip()
        phone = "".join(filter(str.isdigit, item.parent_whatsapp))
        if not name or not phone:
            continue

        db.add(
            models.Student(
                batch_id=data.batch_id,
                name=name,
                parent_name=parent_name or "Parent",
                parent_whatsapp=phone,
            )
        )
        added += 1

    db.commit()
    return {"message": f"{added} students imported", "added_count": added}


@app.get("/batches/{batch_id}/students")
def get_batch_students(batch_id: int, db: Session = Depends(get_db)):
    return (
        db.query(models.Student)
        .filter(models.Student.batch_id == batch_id, models.Student.active == True)
        .all()
    )


@app.put("/students/{student_id}")
def update_student(student_id: int, data: StudentUpdate, db: Session = Depends(get_db)):
    student = db.query(models.Student).filter(models.Student.id == student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found")

    student.name = data.name.strip()
    student.parent_name = data.parent_name.strip()
    student.parent_whatsapp = data.parent_whatsapp.strip()
    if data.batch_id is not None:
        batch = db.query(models.Batch).filter(models.Batch.id == data.batch_id).first()
        if not batch:
            raise HTTPException(status_code=404, detail="Target batch not found")
        student.batch_id = data.batch_id

    db.commit()
    db.refresh(student)
    return student


@app.delete("/students/{student_id}")
def delete_student(student_id: int, db: Session = Depends(get_db)):
    student = db.query(models.Student).filter(models.Student.id == student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found")

    db.query(models.Attendance).filter(models.Attendance.student_id == student_id).delete(
        synchronize_session=False
    )
    db.query(models.Fee).filter(models.Fee.student_id == student_id).delete(
        synchronize_session=False
    )
    db.query(models.TestScore).filter(models.TestScore.student_id == student_id).delete(
        synchronize_session=False
    )
    db.delete(student)
    db.commit()
    return {"message": "Student deleted"}


# Attendance
@app.post("/attendance")
def submit_attendance(
    data: AttendanceSubmit,
    lang: str = Query(default="en", pattern="^(en|mr)$"),
    db: Session = Depends(get_db),
):
    setting = get_or_create_settings(db)
    att_date = data.attendance_date or date.today()
    batch = db.query(models.Batch).filter(models.Batch.id == data.batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    students = (
        db.query(models.Student)
        .filter(models.Student.batch_id == data.batch_id, models.Student.active == True)
        .all()
    )

    db.query(models.Attendance).filter(
        models.Attendance.batch_id == data.batch_id,
        models.Attendance.date == att_date,
    ).delete()

    absent_alerts = []
    date_str = att_date.strftime("%d-%m-%Y")

    for student in students:
        status = "ABSENT" if student.id in data.absent_student_ids else "PRESENT"
        db.add(
            models.Attendance(
                student_id=student.id,
                batch_id=data.batch_id,
                date=att_date,
                status=status,
            )
        )
        if status == "ABSENT":
            if lang == "mr":
                msg = (
                    f"नमस्कार {student.parent_name}, आज दिनांक {date_str} रोजी "
                    f"{batch.name} बॅचसाठी {student.name} अनुपस्थित (Absent) आहे. "
                    f"- {setting.institute_name}"
                )
            else:
                msg = (
                    f"Hello {student.parent_name}, {student.name} was ABSENT for "
                    f"{batch.name} on {date_str}. - {setting.institute_name}"
                )
            absent_alerts.append(
                {
                    "student_name": student.name,
                    "parent_name": student.parent_name,
                    "whatsapp_link": create_whatsapp_link(student.parent_whatsapp, msg),
                }
            )

    db.commit()
    return {
        "absent_count": len(absent_alerts),
        "absent_alerts": absent_alerts,
    }


# Fees
@app.get("/fees")
def get_fees(
    month: str,
    lang: str = Query(default="en", pattern="^(en|mr)$"),
    db: Session = Depends(get_db),
):
    setting = get_or_create_settings(db)
    students = db.query(models.Student).filter(models.Student.active == True).all()
    result = []

    for student in students:
        batch = student.batch
        fee_record = (
            db.query(models.Fee)
            .filter(models.Fee.student_id == student.id, models.Fee.month == month)
            .first()
        )
        status = fee_record.status if fee_record else "PENDING"
        amount = fee_record.amount if fee_record else batch.monthly_fee

        reminder_link = None
        if status == "PENDING":
            if lang == "mr":
                msg = (
                    f"नमस्कार {student.parent_name}, {month} महिन्याचे ({batch.name}) "
                    f"{student.name} चे रु.{amount} शुल्क बाकी आहे. UPI: {setting.upi_id}. "
                    f"- {setting.institute_name}"
                )
            else:
                msg = (
                    f"Hello {student.parent_name}, {student.name}'s fee of Rs.{amount} for "
                    f"{month} ({batch.name}) is pending. UPI: {setting.upi_id}. - {setting.institute_name}"
                )
            reminder_link = create_whatsapp_link(student.parent_whatsapp, msg)

        result.append(
            {
                "receipt_no": f"RCP-{month.replace('-', '')}-{student.id:03d}",
                "institute_name": setting.institute_name,
                "student_id": student.id,
                "student_name": student.name,
                "parent_name": student.parent_name,
                "batch_name": batch.name,
                "month": month,
                "amount": amount,
                "status": status,
                "paid_date": str(fee_record.paid_date) if fee_record and fee_record.paid_date else None,
                "payment_mode": fee_record.payment_mode if fee_record else None,
                "whatsapp_reminder_link": reminder_link,
            }
        )

    return result


@app.post("/fees/{student_id}/pay")
def mark_fee_paid(student_id: int, data: FeePay, db: Session = Depends(get_db)):
    student = db.query(models.Student).filter(models.Student.id == student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found")

    fee_record = (
        db.query(models.Fee)
        .filter(models.Fee.student_id == student_id, models.Fee.month == data.month)
        .first()
    )

    if fee_record:
        fee_record.status = "PAID"
        fee_record.paid_date = date.today()
        fee_record.payment_mode = data.payment_mode
    else:
        fee_record = models.Fee(
            student_id=student_id,
            month=data.month,
            amount=student.batch.monthly_fee,
            status="PAID",
            paid_date=date.today(),
            payment_mode=data.payment_mode,
        )
        db.add(fee_record)

    db.commit()
    return {"message": f"Fee marked PAID for {student.name}"}


# Test Score Broadcast
@app.post("/tests/broadcast")
def broadcast_test_scores(
    data: TestBroadcastSubmit,
    lang: str = Query(default="en", pattern="^(en|mr)$"),
    db: Session = Depends(get_db),
):
    setting = get_or_create_settings(db)
    batch = db.query(models.Batch).filter(models.Batch.id == data.batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    highest_score = max([s.marks_obtained for s in data.scores], default=0)
    report_cards = []

    for item in data.scores:
        student = db.query(models.Student).filter(models.Student.id == item.student_id).first()
        if not student:
            continue

        db.add(
            models.TestScore(
                batch_id=data.batch_id,
                student_id=student.id,
                test_name=data.test_name,
                marks_obtained=item.marks_obtained,
                max_marks=data.max_marks,
            )
        )

        pct = round((item.marks_obtained / data.max_marks) * 100, 1) if data.max_marks else 0
        if lang == "mr":
            msg = (
                f"निकाल पत्रक - {setting.institute_name}\n"
                f"विद्यार्थी: {student.name} ({batch.name})\n"
                f"चाचणी: {data.test_name}\n"
                f"गुण: {item.marks_obtained}/{data.max_marks} ({pct}%)\n"
                f"बॅचमधील सर्वोच्च गुण: {highest_score}/{data.max_marks}"
            )
        else:
            msg = (
                f"Report Card - {setting.institute_name}\n"
                f"Student: {student.name} ({batch.name})\n"
                f"Test: {data.test_name}\n"
                f"Score: {item.marks_obtained}/{data.max_marks} ({pct}%)\n"
                f"Batch Highest: {highest_score}/{data.max_marks}"
            )

        report_cards.append(
            {
                "student_name": student.name,
                "parent_name": student.parent_name,
                "score_text": f"{item.marks_obtained}/{data.max_marks}",
                "whatsapp_link": create_whatsapp_link(student.parent_whatsapp, msg),
            }
        )

    db.commit()
    return {"highest_score": highest_score, "report_cards": report_cards}