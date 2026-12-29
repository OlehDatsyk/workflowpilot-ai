import { WorkflowEditor } from '@/components/editor/editor';

export default async function WorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WorkflowEditor key={id} id={id} />;
}
