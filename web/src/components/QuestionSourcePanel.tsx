import { useRef, useState, type ChangeEvent } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import type { CompanyPack, SourceTab } from "../types";

interface QuestionSourcePanelProps {
  sourceTab: SourceTab;
  companies: CompanyPack[];
  selectedCompanyId: string | null;
  generating: boolean;
  onSelectSource: (tab: SourceTab) => void;
  onSelectCompanyPreset: (pack: CompanyPack) => void;
  onGenerateFromJd: (input: {
    company: string;
    role: string;
    jobDescription: string;
  }) => void;
}

export function QuestionSourcePanel({
  sourceTab,
  companies,
  selectedCompanyId,
  generating,
  onSelectSource,
  onSelectCompanyPreset,
  onGenerateFromJd,
}: QuestionSourcePanelProps) {
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [jobDescription, setJobDescription] = useState("");
  const drawerRef = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      if ((sourceTab !== "company" && sourceTab !== "jd") || !drawerRef.current) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced) return;
      gsap.from(drawerRef.current, {
        autoAlpha: 0,
        y: -6,
        duration: 0.2,
        ease: "power2.out",
        clearProps: "transform",
      });
    },
    { scope: drawerRef, dependencies: [sourceTab], revertOnUpdate: true }
  );

  const handleFileLoad = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setJobDescription(text.slice(0, 5500));
    e.target.value = "";
  };

  const canGenerate = Boolean(
    company.trim() || role.trim() || jobDescription.trim()
  );

  return (
    <div className="flex flex-col gap-3">
      <div>
        <div className="tech-label mb-2">01 / SOURCE</div>
        <div
          className="seg-bar"
          style={{ gridTemplateColumns: "0.72fr 0.86fr 1.1fr 1.22fr" }}
        >
          <button
            type="button"
            className="seg-item whitespace-nowrap !px-1.5 !text-[12.5px]"
            aria-pressed={sourceTab === "dsa"}
            onClick={() => onSelectSource("dsa")}
          >
            DSA
          </button>
          <button
            type="button"
            className="seg-item whitespace-nowrap !px-1.5 !text-[12.5px]"
            aria-pressed={sourceTab === "dbms"}
            onClick={() => onSelectSource("dbms")}
          >
            DBMS
          </button>
          <button
            type="button"
            className="seg-item whitespace-nowrap !px-1.5 !text-[12.5px]"
            aria-pressed={sourceTab === "company"}
            onClick={() => onSelectSource("company")}
          >
            Company
          </button>
          <button
            type="button"
            className="seg-item whitespace-nowrap !px-1.5 !text-[12.5px]"
            aria-pressed={sourceTab === "jd"}
            onClick={() => onSelectSource("jd")}
          >
            Custom JD
          </button>
        </div>
      </div>

      {sourceTab === "company" && (
        <div ref={drawerRef} className="panel-inset flex flex-col gap-2.5">
          <div className="tech-label">COMPANY PACK</div>
          <div className="grid grid-cols-2 gap-1.5">
            {companies.map((pack) => (
              <button
                key={pack.id}
                type="button"
                onClick={() => onSelectCompanyPreset(pack)}
                className="btn-inst btn-inst--secondary !min-h-[36px] !px-2.5 !text-[12px]"
                style={
                  selectedCompanyId === pack.id
                    ? {
                        background: "var(--surface-raised)",
                        borderColor: "var(--accent)",
                        color: "var(--text-primary)",
                      }
                    : { borderColor: "var(--border)", color: "var(--text-secondary)" }
                }
                aria-pressed={selectedCompanyId === pack.id}
              >
                {pack.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {sourceTab === "jd" && (
        <div ref={drawerRef} className="panel-inset flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="tech-label">JOB DESCRIPTION</span>
            <label
              className="font-mono-meta cursor-pointer text-[11px] underline"
              style={{ color: "var(--accent)" }}
            >
              Upload .txt
              <input
                type="file"
                accept=".txt,.md,text/plain,text/markdown"
                className="sr-only"
                onChange={handleFileLoad}
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder="Company"
              aria-label="Target company"
              className="h-9 rounded-[4px] border px-2.5 text-[13px]"
              style={{
                borderColor: "var(--border-strong)",
                background: "var(--canvas)",
                color: "var(--text-primary)",
              }}
            />
            <input
              type="text"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder="Role"
              aria-label="Target role"
              className="h-9 rounded-[4px] border px-2.5 text-[13px]"
              style={{
                borderColor: "var(--border-strong)",
                background: "var(--canvas)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <textarea
            value={jobDescription}
            onChange={(e) => setJobDescription(e.target.value)}
            rows={3}
            placeholder="Paste job description or skills…"
            aria-label="Job description text"
            className="w-full resize-y rounded-[4px] border p-2.5 text-[13px] leading-[1.45]"
            style={{
              borderColor: "var(--border-strong)",
              background: "var(--canvas)",
              color: "var(--text-primary)",
            }}
          />

          <button
            type="button"
            disabled={!canGenerate || generating}
            onClick={() =>
              onGenerateFromJd({
                company,
                role,
                jobDescription,
              })
            }
            className="btn-inst btn-inst--secondary w-full !min-h-[38px] !text-[13px]"
            style={
              canGenerate
                ? { borderColor: "var(--accent)", color: "var(--text-primary)" }
                : undefined
            }
          >
            {generating ? "Generating…" : "Generate questions"}
          </button>
        </div>
      )}
    </div>
  );
}
