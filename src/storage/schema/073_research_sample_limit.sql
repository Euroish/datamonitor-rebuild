ALTER TABLE intel_research_task
  DROP CONSTRAINT intel_research_task_sample_limit_check,
  ADD CONSTRAINT intel_research_task_sample_limit_check CHECK (sample_limit BETWEEN 1 AND 50000);
