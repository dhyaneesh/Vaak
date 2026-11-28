import { useRef, useState, type ChangeEvent } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import type { CompanyPack, TrackId, TracksMap } from "../types";

interface QuestionSourcePanelProps {
  track: TrackId;
  tracks: TracksMap;
  companies: CompanyPack[];
  selectedCompanyId: string | null;
  generating: boolean;
  onSelectTrack: (track: TrackId) => void;
  onSelectCompanyPreset: (pack: CompanyPack) => void;
  onGenerateFromJd: (input: {
    company: string;
    role: string;
    jobDescription: string;
  }) => void;
}

export function QuestionSourcePanel({
  track,
  tracks,
  companies,
  selectedCompanyId,
  generating,
  onSelectTrack,
  onSelectCompanyPreset,
  onGenerateFromJd,
}: QuestionSourcePanelProps) {
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [jobDescription, setJobDescription] = useState("");
  const drawerRef = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      if (track !== "custom" || !drawerRef.current) return;
      const mm = gsap.matchMedia();
      mm.add(
        {
          reduce: "(prefers-reduced-motion: reduce)",
          normal: "(prefers-reduced-motion: no-preference)",
        },
        (ctx) => {
          const reduced = Boolean(ctx.conditions?.reduce);
          if (reduced) return;
          const tl = gsap.timeline({ defaults: { ease: "power2.out" } });
          tl.from(
            drawerRef.current,
            { autoAlpha: 0, y: -8, duration: 0.26, clearProps: "transform" },
            0
          );
          const chips = drawerRef.current?.querySelectorAll("[data-company-chip]");
          if (chips && chips.length) {
            tl.from(
              chips,
              {
                autoAlpha: 0,
                y: 6,
                duration: 0.22,
                stagger: 0.03,
                clearProps: "transform",
              },
              0.06
            );
          }
        },
        drawerRef
      );
      return () => mm.revert();
    },
    { scope: drawerRef, dependencies: [track], revertOnUpdate: true }
  );

  const activePack = companies.find((c) => c.id === selectedCompanyId) ?? null;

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
    <div data-anim="card" className="flex flex-col gap-3">
      <div>
        <div
          className="font-mono-meta mb-2.5 text-[13px]"
          style={{ color: "var(--muted)" }}
        >
          01 · QUESTION SOURCE
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="seg-choice"
            aria-pressed={track === "dsa"}
            onClick={() => onSelectTrack("dsa")}
          >
            DSA ({tracks.dsa?.length ?? 5})
          </button>
          <button
            type="button"
            className="seg-choice"
            aria-pressed={track === "dbms"}
            onClick={() => onSelectTrack("dbms")}
          >
            DBMS ({tracks.dbms?.length ?? 5})
          </button>
          <button
            type="button"
            className="seg-choice"
            aria-pressed={track === "custom"}
            onClick={() => onSelectTrack("custom")}
          >
            Company / JD
          </button>
        </div>
      </div>

      {track === "custom" && (
        <div ref={drawerRef} className="rail-card flex flex-col gap-3.5">
          <div>
            <div
              className="font-mono-meta mb-2 text-[12px]"
              style={{ color: "var(--muted)" }}
            >
              USUALLY ASKED BY COMPANY
            </div>
            <div className="flex flex-wrap gap-1.5">
              {companies.map((pack) => (
                <button
                  key={pack.id}
                  type="button"
                  data-company-chip
                  onClick={() => onSelectCompanyPreset(pack)}
                  className="seg-choice !min-h-[38px] !px-3 !text-[13px]"
                  aria-pressed={selectedCompanyId === pack.id}
                >
                  {pack.name}
                </button>
              ))}
            </div>
            {activePack && (
              <div
                className="font-mono-meta mt-2 text-[12px]"
                style={{ color: "var(--muted)" }}
              >
                Focus: {activePack.focus}
              </div>
            )}
          </div>

          <div
            className="border-t pt-3.5"
            style={{ borderColor: "var(--line)" }}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span
                className="font-mono-meta text-[12px]"
                style={{ color: "var(--muted)" }}
              >
                OR PASTE JOB DESCRIPTION
              </span>
              <label
                className="font-mono-meta cursor-pointer text-[12px] underline"
                style={{ color: "var(--accent)" }}
              >
                Load .txt/.md
                <input
                  type="file"
                  accept=".txt,.md,text/plain,text/markdown"
                  className="sr-only"
                  onChange={handleFileLoad}
                />
              </label>
            </div>

            <div className="mb-2 grid grid-cols-2 gap-2">
              <input
                type="text"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                placeholder="Company (e.g. Razorpay)"
                aria-label="Target company"
                className="h-10 rounded-[6px] border px-3 text-[14px]"
                style={{
                  borderColor: "var(--line-strong)",
                  background: "var(--bg)",
                  color: "var(--ink)",
                }}
              />
              <input
                type="text"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="Role (e.g. Backend Intern)"
                aria-label="Target role"
                className="h-10 rounded-[6px] border px-3 text-[14px]"
                style={{
                  borderColor: "var(--line-strong)",
                  background: "var(--bg)",
                  color: "var(--ink)",
                }}
              />
            </div>

            <textarea
              value={jobDescription}
              onChange={(e) => setJobDescription(e.target.value)}
              rows={2}
              placeholder="Paste skills or job description (e.g. REST APIs, PostgreSQL indexing, Redis caching, React hooks, Docker)…"
              aria-label="Job description text"
              className="w-full resize-y rounded-[6px] border p-2.5 text-[14px] leading-[1.45]"
              style={{
                borderColor: "var(--line-strong)",
                background: "var(--bg)",
                color: "var(--ink)",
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
              className="vaak-btn vaak-btn--primary mt-2.5 w-full !min-h-[44px] !text-[14px]"
            >
              {generating ? "Building viva questions…" : "Build viva questions from JD"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
