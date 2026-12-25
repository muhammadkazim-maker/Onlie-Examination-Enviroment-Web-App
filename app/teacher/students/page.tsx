"use client";

import { formatResilientFetchError, resilientFetch } from "@/lib/utils/resilient-fetch";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { StudentDirectoryGrid } from "@/components/shared/student-directory-grid";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Button } from "@/components/ui/button";
import type {
  DirectoryClassOption,
  StudentDirectoryItem,
} from "@/lib/student-directory";

interface TeacherStudentsResponse {
  students?: StudentDirectoryItem[];
  classes?: DirectoryClassOption[];
  error?: string;
}

export default function TeacherStudentsPage() {
  const { profile, getIdToken } = useAuth();
  const [students, setStudents] = React.useState<StudentDirectoryItem[]>([]);
  const [classes, setClasses] = React.useState<DirectoryClassOption[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const fetchStudentDirectory = React.useCallback(async (): Promise<{
    students: StudentDirectoryItem[];
    classes: DirectoryClassOption[];
  }> => {
    const token = await getIdToken();
    if (!token) {
      throw new Error("Your session has expired. Please sign in again.");
    }
    const res = await resilientFetch("/api/teacher/students", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as TeacherStudentsResponse;
    if (!res.ok) {
      throw new Error(data.error || "Failed to load enrolled students.");
    }
    return {
      students: Array.isArray(data.students) ? data.students : [],
      classes: Array.isArray(data.classes) ? data.classes : [],
    };
  }, [getIdToken]);

  const handleManualRefresh = React.useCallback(async () => {
    if (!profile) return;
    setRefreshing(true);
    setError(null);
    try {
      const data = await fetchStudentDirectory();
      setStudents(data.students);
      setClasses(data.classes);
    } catch (err) {
      setError(
        formatResilientFetchError(err, "Failed to load enrolled students.")
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [profile, fetchStudentDirectory]);

  React.useEffect(() => {
    if (!profile) return;
    let active = true;
    fetchStudentDirectory()
      .then((data) => {
        if (!active) return;
        setStudents(data.students);
        setClasses(data.classes);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error ? err.message : "Failed to load enrolled students."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [profile, fetchStudentDirectory]);

  return (
    <TeacherShell
      title="Students"
      subtitle="Browse all enrolled HES students in join order and open any Grand Record."
      breadcrumbs={[
        { label: "Dashboard", href: "/teacher" },
        { label: "Students" },
      ]}
      actions={
        <Button
          type="button"
          variant="outline"
          disabled={loading || refreshing}
          onClick={() => void handleManualRefresh()}
          className="min-h-[40px] lg:h-9 lg:min-h-0 gap-1.5 text-xs font-semibold"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
          />
          Refresh
        </Button>
      }
    >
      <StudentDirectoryGrid
        students={students}
        classes={classes}
        loading={loading}
        error={error}
        onRetry={() => void handleManualRefresh()}
        getGrandRecordHref={(student) =>
          `/teacher/records/students/${encodeURIComponent(student.id)}`
        }
        emptyTitle="No enrolled students found"
        emptyDescription="Students will appear here in enrollment order as soon as they register on the portal or once your filter is cleared."
      />
    </TeacherShell>
  );
}
