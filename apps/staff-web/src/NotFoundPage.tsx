import { PageHeader } from '@wardline/ui';
import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <>
      <PageHeader title="There is no page here" />
      <p>
        The address may be old. <Link to="/">Go to today’s view</Link>.
      </p>
    </>
  );
}
