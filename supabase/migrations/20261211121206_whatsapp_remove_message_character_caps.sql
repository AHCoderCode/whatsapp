-- Remove the arbitrary 2,000-character application cap from message text and channel posts.
-- Preserve identity, membership, sender, block and attachment validation.
ALTER TABLE public.aeroshell_messages DROP CONSTRAINT IF EXISTS aeroshell_messages_body_check;
ALTER TABLE public.aeroshell_messages ADD CONSTRAINT aeroshell_messages_body_check CHECK (
 (message_type='text' AND char_length(btrim(body))>=1 AND attachment_path IS NULL AND attachment_name IS NULL AND attachment_mime IS NULL AND attachment_size IS NULL AND voice_duration_ms IS NULL)
 OR (message_type='file' AND attachment_path IS NOT NULL AND attachment_name IS NOT NULL
  AND char_length(attachment_name) BETWEEN 1 AND 200 AND attachment_name !~* '[.](mp4|mov|m4v|webm|mkv|avi|mpeg|mpg|3gp|ogv)$'
  AND attachment_mime IS NOT NULL AND char_length(attachment_mime) BETWEEN 1 AND 120 AND attachment_mime NOT LIKE 'video/%'
  AND attachment_size BETWEEN 1 AND 15728640 AND voice_duration_ms IS NULL)
 OR (message_type='voice' AND attachment_path IS NOT NULL AND attachment_name IS NOT NULL
  AND char_length(attachment_name) BETWEEN 1 AND 200 AND attachment_mime LIKE 'audio/%'
  AND attachment_size BETWEEN 1 AND 15728640 AND voice_duration_ms BETWEEN 1 AND 120000)
);
ALTER TABLE public.whatsapp_channel_posts DROP CONSTRAINT IF EXISTS whatsapp_channel_posts_body_check;
ALTER TABLE public.whatsapp_channel_posts ADD CONSTRAINT whatsapp_channel_posts_body_check CHECK (char_length(btrim(body))>=1);
DROP POLICY IF EXISTS "Send messages as yourself" ON public.aeroshell_messages;
CREATE POLICY "Send messages as yourself" ON public.aeroshell_messages FOR INSERT TO authenticated WITH CHECK (
 sender_id=(SELECT auth.uid()) AND (
  (group_id IS NULL AND recipient_id IS NOT NULL AND recipient_id<>(SELECT auth.uid())
   AND private.aeroshell_are_friends(sender_id,recipient_id)
   AND EXISTS(SELECT 1 FROM public.aeroshell_profiles p WHERE p.id=aeroshell_messages.recipient_id))
  OR (group_id IS NOT NULL AND recipient_id IS NULL AND private.aeroshell_group_is_member(group_id,(SELECT auth.uid())))
 ) AND (
  (message_type='text' AND char_length(btrim(body))>=1)
  OR (message_type='file' AND attachment_path IS NOT NULL AND attachment_size BETWEEN 1 AND 15728640)
  OR (message_type='voice' AND attachment_path IS NOT NULL AND attachment_mime LIKE 'audio/%'
   AND attachment_size BETWEEN 1 AND 15728640 AND voice_duration_ms BETWEEN 1 AND 120000)
 )
);
DROP POLICY IF EXISTS "Senders can edit their own text messages" ON public.aeroshell_messages;
CREATE POLICY "Senders can edit their own text messages" ON public.aeroshell_messages FOR UPDATE TO authenticated
USING (sender_id=(SELECT auth.uid()) AND message_type='text')
WITH CHECK (sender_id=(SELECT auth.uid()) AND message_type='text' AND char_length(btrim(body))>=1);
NOTIFY pgrst,'reload schema';
