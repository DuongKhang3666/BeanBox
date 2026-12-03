// Test cho .semgrep/beanbox-react.yml. Chạy: semgrep --test .semgrep/
import { serializeJsonLd } from '@/features/catalog/jsonld';

export function Bad(props: { userText: string }) {
  // ruleid: beanbox-dangerously-set-inner-html
  return <div dangerouslySetInnerHTML={{ __html: props.userText }} />;
}

export function Good({ data }: { data: unknown }) {
  return (
    // ok: beanbox-dangerously-set-inner-html
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />
  );
}

export function Plain({ text }: { text: string }) {
  // ok: beanbox-dangerously-set-inner-html
  return <p>{text}</p>;
}
