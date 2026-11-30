import PageHeader from '@/components/reusables/PageHeader';
import { useTranslation } from 'react-i18next';
import RedteamForm from './components/RedteamForm';

export default function NewRun() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader
        title={t('pages.newScan.title')}
        description={t('pages.newScan.description')}
      />
      <RedteamForm />
    </>
  );
}
