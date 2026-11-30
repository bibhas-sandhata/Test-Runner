import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import SectionCard from '@/components/reusables/SectionCard';
import CopyButton from '@/components/reusables/CopyButton';
import ScrollableText from '@/components/reusables/ScrollableText';
import { REDTEAM_FORM_DEFAULTS } from '@/forms/schemas';
import { formToYaml, runToFormValues } from '@/lib/scanYaml';

/**
 * A run's stored scan configuration as promptfoo YAML -- copy it, download it, or open it
 * in New Scan (YAML mode) to tweak and run again.
 */
export default function RunConfigPanel({ run }: { run: Record<string, unknown> }) {
  const navigate = useNavigate();
  const yaml = useMemo(() => formToYaml(runToFormValues(run, REDTEAM_FORM_DEFAULTS)), [run]);
  const fileName = `${String(run.name || 'scan').replace(/[^\w.-]+/g, '-').slice(0, 50)}-${String(run.id).slice(0, 8)}.yaml`;

  function download() {
    const url = URL.createObjectURL(new Blob([yaml], { type: 'text/yaml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <SectionCard
      title="Scan configuration"
      description={run.scan_config ? 'Exactly as this scan was submitted, in promptfoo config format.' : 'Rebuilt from this run’s stored settings, in promptfoo config format.'}
      actions={
        <>
          <CopyButton text={yaml} ariaLabel="Copy YAML" />
          <Button variant="outline" onClick={download}>
            <Download className="size-4" />
            Download .yaml
          </Button>
          <Button onClick={() => navigate('/new', { state: { yaml } })}>
            <Pencil className="size-4" />
            Edit as new scan
          </Button>
        </>
      }
    >
      <ScrollableText as="code" size="lg" className="!max-h-[70vh] rounded-lg border bg-muted/40 p-4 font-mono text-xs leading-relaxed">
        {yaml}
      </ScrollableText>
    </SectionCard>
  );
}
