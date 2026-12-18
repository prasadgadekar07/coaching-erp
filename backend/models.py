from sqlalchemy import Column, Integer, String, Boolean, ForeignKey, Date
from sqlalchemy.orm import relationship
from datetime import date
from database import Base


class Setting(Base):
    __tablename__ = "settings"

    id = Column(Integer, primary_key=True, index=True)
    institute_name = Column(String, default="Elevate Coaching Classes")
    upi_id = Column(String, default="elevateclasses@okaxis")
    pin = Column(String, default="1234")


class Teacher(Base):
    __tablename__ = "teachers"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    phone = Column(String, unique=True, index=True, nullable=False)
    active = Column(Boolean, default=True)


class Batch(Base):
    __tablename__ = "batches"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    timing = Column(String, nullable=False)
    monthly_fee = Column(Integer, nullable=False)

    students = relationship("Student", back_populates="batch")
    tests = relationship("TestScore", back_populates="batch")


class Student(Base):
    __tablename__ = "students"

    id = Column(Integer, primary_key=True, index=True)
    batch_id = Column(Integer, ForeignKey("batches.id"), nullable=False)
    roll_no = Column(Integer, nullable=True)
    name = Column(String, nullable=False)
    parent_name = Column(String, nullable=False)
    parent_whatsapp = Column(String, nullable=False)
    joining_date = Column(Date, default=date.today)
    active = Column(Boolean, default=True)

    batch = relationship("Batch", back_populates="students")
    attendance_records = relationship("Attendance", back_populates="student")
    fee_records = relationship("Fee", back_populates="student")
    test_scores = relationship("TestScore", back_populates="student")


class Attendance(Base):
    __tablename__ = "attendance"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False)
    batch_id = Column(Integer, ForeignKey("batches.id"), nullable=False)
    date = Column(Date, default=date.today, nullable=False)
    status = Column(String, nullable=False)

    student = relationship("Student", back_populates="attendance_records")


class Fee(Base):
    __tablename__ = "fees"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False)
    month = Column(String, nullable=False)
    amount = Column(Integer, nullable=False)
    status = Column(String, default="PENDING")
    due_date = Column(Date, nullable=True)
    paid_date = Column(Date, nullable=True)
    payment_mode = Column(String, nullable=True)

    student = relationship("Student", back_populates="fee_records")


class TestScore(Base):
    __tablename__ = "test_scores"

    id = Column(Integer, primary_key=True, index=True)
    batch_id = Column(Integer, ForeignKey("batches.id"), nullable=False)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False)
    test_name = Column(String, nullable=False)
    marks_obtained = Column(Integer, nullable=False)
    max_marks = Column(Integer, nullable=False)
    test_date = Column(Date, default=date.today)

    batch = relationship("Batch", back_populates="tests")
    student = relationship("Student", back_populates="test_scores")