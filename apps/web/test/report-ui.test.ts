import type { LaborCostProjectRow } from "@fynrafinance/client";
import { describe, expect, it } from "vitest";
import {
  laborCostMonthNote,
  laborCostProjectName,
  laborCostProjectNotes,
  laborCostUnitName,
  peopleCountLabel,
} from "@/app/app/report-ui";

const project: LaborCostProjectRow = {
  kind: "PROJECT",
  projectId: "01a29d99-0000-7000-8000-000000000001",
  projectName: "Nowy magazyn",
  incomeAmount: 0,
  costAmount: 0,
  skippedCostAmount: 0,
  laborCostAmount: 7_900_00,
  resultAmount: -7_900_00,
  missingRateCount: 0,
  laborMinutes: 9_010,
  laborCostMonths: 2,
  includesSmaller: false,
};

describe("teksty raportu kosztów pracy (ADR-0128)", () => {
  it("odmienia osoby i mówi, ilu osobom brakuje danych", () => {
    expect([1, 3, 12, 22].map(peopleCountLabel)).toEqual(["1 osoba", "3 osoby", "12 osób", "22 osoby"]);
    const receivedAt = "2026-12-02T10:15:00.000Z";
    expect(laborCostMonthNote({ receivedAt, employeeCount: 12, missingCount: 2 })).toBe(
      "12 osób. Bez 2 osób, brakuje danych.",
    );
    expect(laborCostMonthNote({ receivedAt, employeeCount: 3, missingCount: 0 })).toBe("3 osoby.");
    expect(laborCostMonthNote(null)).toBe("Kadry nie przekazały jeszcze sum z HiraHR");
  });

  it("nazywa pracę bez osobnego projektu i jednostki", () => {
    expect(laborCostProjectName(project)).toBe("Nowy magazyn");
    expect(laborCostProjectName({ kind: "PROJECT", projectName: null })).toBe("Nieznany projekt");
    expect(laborCostProjectName({ kind: "OTHER_PROJECTS", projectName: null })).toBe("Inne projekty");
    expect(laborCostProjectName({ kind: "OUTSIDE_PROJECTS", projectName: null })).toBe("Poza projektami");
    expect(laborCostUnitName({ unitId: null, unitName: null })).toBe("Cała firma, bez jednostki");
  });

  it("dopisuje czas pracy, niepełny okres i połączone małe projekty", () => {
    expect(laborCostProjectNotes(project, 2)).toEqual(["150 godz. pracy"]);
    expect(laborCostProjectNotes({ ...project, laborCostMonths: 1, includesSmaller: true }, 3)).toEqual([
      "150 godz. pracy",
      "koszt pracy za 1 z 3 miesięcy",
      "w tym mniejsze projekty",
    ]);
    expect(laborCostProjectNotes({ ...project, laborMinutes: null, laborCostMonths: 0 }, 3)).toEqual([]);
  });
});
