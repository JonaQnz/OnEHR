import FormBuilders from 'react-form-builder2';

const ElementStore = (FormBuilders as any).ElementStore;

/**
 * The react-form-builder2 canvas item list, shared by the designer surfaces
 * (canvas, inspector, toolbar) so they all read and write the same store
 * instead of keeping their own copy.
 */
export const canvasStore: {
  getData(): any[];
  setData(items: any[], notify: boolean): void;
} = {
  getData() {
    return ElementStore.state?.data || [];
  },
  setData(items: any[], notify: boolean) {
    ElementStore.dispatch('setData', items, notify);
  },
};
