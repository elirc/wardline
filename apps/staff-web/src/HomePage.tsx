import { useQuery } from '@tanstack/react-query';
import { ErrorNotice, Loading, Notice, PageHeader } from '@wardline/ui';

async function checkApi() {
  const response = await fetch('/health/ready');
  if (!response.ok) throw new Error('not ready');
  return true;
}

export function HomePage() {
  const status = useQuery({ queryKey: ['health'], queryFn: checkApi });
  return (
    <>
      <PageHeader title="Today" />
      {status.isPending && <Loading label="Connecting" />}
      {status.isError && <ErrorNotice error={status.error} onRetry={() => void status.refetch()} />}
      {status.isSuccess && <Notice tone="success">Connected to the clinic system.</Notice>}
    </>
  );
}
