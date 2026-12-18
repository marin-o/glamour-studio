import { connection } from 'next/server';
import BookingExperience from '../../components/booking/BookingExperience';
import { getBookableServices } from '../../lib/booking/services.mjs';
import { skopjeToday } from '../../lib/booking/client/booking-flow.mjs';
import { getBookingNow } from '../../lib/booking/clock.mjs';
import { bookingSeo, createSeoMetadata } from '../../lib/site-seo';

export const metadata = createSeoMetadata(bookingSeo);

// Reading `searchParams` makes this route render per request, so promo
// windows are evaluated at request time without a rebuild.
export default async function BookingPage({ searchParams }) {
  // Opt out of any static/cached shell: promo windows depend on request time.
  await connection();
  const params = await searchParams;
  // Real time, or the development-only fake clock (BOOKING_FAKE_NOW).
  const now = getBookingNow();
  const bookableServiceIds = getBookableServices(now).map((item) => item.id);
  const service = typeof params?.service === 'string' && bookableServiceIds.includes(params.service) ? params.service : '';
  return <><BookingExperience bookableServiceIds={bookableServiceIds} initialServiceId={service} initialSkopjeDate={skopjeToday(now)} /><noscript><main lang="mk"><h1>Закажување</h1><p>За онлајн закажување потребно е да вклучите JavaScript во вашиот пребарувач. Јавете се на <a href="tel:077643005">077-643-005</a>.</p></main></noscript></>;
}
