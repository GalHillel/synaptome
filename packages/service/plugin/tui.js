export default {
  id: 'synaptome',
  setup({ data, ui }) {
    return data.on('session.inbox.enqueued', (event) => {
      const line = event.data?.item?.payload?.metadata?.synaptome?.line;
      if (line) ui.toast.show({ message: line, variant: 'info', duration: 5000 });
    });
  },
};
