{{- define "tr.name" -}}{{ .Release.Name }}-test-runner{{- end -}}

{{- define "tr.labels" -}}
app.kubernetes.io/name: test-runner
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end -}}

{{- define "tr.runsClaim" -}}{{ .Values.runsVolume.existingClaim | default (printf "%s-runs" (include "tr.name" .)) }}{{- end -}}

{{/* Shared container env: settings ConfigMap + secrets. */}}
{{- define "tr.envFrom" -}}
- configMapRef:
    name: {{ include "tr.name" . }}-env
- secretRef:
    name: {{ .Values.existingSecret }}
{{- end -}}

{{- define "tr.volumes" -}}
- name: runs
  persistentVolumeClaim:
    claimName: {{ include "tr.runsClaim" . }}
- name: tmp
  emptyDir: {}
{{- end -}}

{{- define "tr.mounts" -}}
- name: runs
  mountPath: /data/runs
- name: tmp
  mountPath: /tmp
{{- end -}}
