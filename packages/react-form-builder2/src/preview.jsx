/**
  * <Preview />
  */

import React from 'react';
import { CanvasDrop, applyDrop, resolveDrop } from './canvas-drop';
import store from './stores/store';
import FormElementsEdit from './form-dynamic-edit';
import SortableFormElements from './sortable-form-elements';
import CustomDragLayer from './form-elements/component-drag-layer';

const { PlaceHolder } = SortableFormElements;

export default class Preview extends React.Component {
  state = {
    data: [],
    answer_data: {},
  };

  constructor(props) {
    super(props);

    const { onLoad, onPost } = props;
    store.setExternalHandler(onLoad, onPost);

    this.editForm = React.createRef();
    this.canvasRoot = React.createRef();
    this.state = {
      data: props.data || [],
      answer_data: {},
    };
    this.seq = 0;
    this._unmounted = false;
    this._unsubscribe = null;
    this._onStoreUpdate = state => this._onUpdate(state.data);

    this._onUpdate = this._onChange.bind(this);
    this.getDataById = this.getDataById.bind(this);
    this.getIndexById = this.getIndexById.bind(this);
    this.removeChild = this.removeChild.bind(this);
    this._onDestroy = this._onDestroy.bind(this);
  }

  componentDidMount() {
    const { data, url, saveUrl, saveAlways } = this.props;
    const subscribed = store.subscribe(this._onStoreUpdate);
    if (typeof subscribed === 'function') {
      this._unsubscribe = subscribed;
    } else {
      // beedle 0.8.1's subscribe() returns true, not an unsubscribe function.
      // Remove this listener directly from its subscriber list instead.
      this._unsubscribe = () => {
        const callbacks = store.callbacks;
        if (!Array.isArray(callbacks)) return;
        const index = callbacks.indexOf(this._onStoreUpdate);
        if (index !== -1) callbacks.splice(index, 1);
      };
    }
    store.dispatch('load', { loadUrl: url, saveUrl, data: data || [], saveAlways });
    document.addEventListener('mousedown', this.editModeOff);
  }

  componentDidUpdate() {
    const id = this.pendingDrop;
    if (id == null) return;
    this.pendingDrop = null;
    const root = this.canvasRoot.current;
    if (!root?.closest('[data-designer-kind="clinical-form"]') ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    // Animate the rendered card once, leaving the measured drop wrapper in place.
    const handle = Array.from(root.querySelectorAll('[data-drag-id]'))
      .find(node => node.dataset.dragId === String(id));
    handle?.closest('.rfb-item')?.animate?.([
      { transform: 'translateY(-10px) scale(.982)', opacity: .7, outline: '2px solid rgba(2,132,199,.45)' },
      { transform: 'translateY(0) scale(1)', opacity: 1, outline: '2px solid rgba(2,132,199,0)' },
    ], { duration: 360, easing: 'cubic-bezier(.2,.8,.25,1)' });
  }

  componentWillUnmount() {
    this._unmounted = true;
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
    document.removeEventListener('mousedown', this.editModeOff);
  }

  editModeOff = (e) => {
    if (this.editForm.current && !this.editForm.current.contains(e.target)) {
      this.manualEditModeOff();
    }
  }

  manualEditModeOff = () => {
    const { editElement } = this.props;
    if (editElement && editElement.dirty) {
      editElement.dirty = false;
      this.updateElement(editElement);
    }
    this.props.manualEditModeOff();
  }

  _setValue(text) {
    return text.replace(/[^A-Z0-9]+/ig, '_').toLowerCase();
  }

  updateElement(element) {
    if (this._unmounted) return;
    const { data } = this.state;
    let found = false;

    for (let i = 0, len = data.length; i < len; i++) {
      if (element.id === data[i].id) {
        // The inspector may have opened before a child was moved or deleted.
        const current = data[i];
        const updated = { ...element };
        for (const key of ['childItems', 'parentId', 'parentIndex', 'col']) {
          if (key in current) updated[key] = current[key];
          else delete updated[key];
        }
        data[i] = updated;
        found = true;
        break;
      }
    }

    if (found) {
      this.seq = this.seq > 100000 ? 0 : this.seq + 1;
      store.dispatch('updateOrder', data);
    }
  }

  _onChange(data) {
    const answer_data = {};

    data.forEach((item) => {
      if (item && item.readOnly && this.props.variables[item.variableKey]) {
        answer_data[item.field_name] = this.props.variables[item.variableKey];
      }
    });

    this.setState({
      data,
      answer_data,
    });
  }

  _onDestroy(item) {
    const { data } = this.state;
    const current = this.getDataById(item.id);
    if (!current) return;

    // Publish one consistent tree. A stale slot must never delete a moved field.
    const children = new Map();
    data.forEach(entry => {
      if (!entry.parentId) return;
      if (!children.has(entry.parentId)) children.set(entry.parentId, []);
      children.get(entry.parentId).push(entry.id);
    });
    const removed = new Set([current.id]);
    removed.forEach(id => {
      (children.get(id) || []).forEach(childId => removed.add(childId));
    });
    const parent = this.getDataById(current.parentId);
    if (parent && Array.isArray(parent.childItems)) {
      parent.childItems = parent.childItems.map(id => removed.has(id) ? null : id);
    }
    if (this.props.editElement && removed.has(this.props.editElement.id)) {
      this.props.manualEditModeOff();
    }
    this.seq += 1;
    store.dispatch('updateOrder', data.filter(entry => !removed.has(entry.id)));
  }

  getDataById(id) {
    const { data } = this.state;
    return data.find(x => x && x.id === id);
  }

  getIndexById(id) {
    return this.state.data.findIndex(x => x && x.id === id);
  }

  removeChild(item, col) {
    const child = this.getDataById(item.childItems[col]);
    if (child && child.parentId === item.id) this._onDestroy(child);
  }

  getElement(item, index) {
    if (item.custom) {
      if (!item.component || typeof item.component !== 'function') {
        const restoredComponent = this.props.registry.get(item.key);
        // eslint-disable-next-line no-param-reassign
        item.component = restoredComponent;
      }
    }
    const SortableFormElement = SortableFormElements[item.element];

    if (SortableFormElement === null) {
      return null;
    }
    return <SortableFormElement id={item.id} seq={this.seq} index={index} mutable={false} parent={this.props.parent} editModeOn={this.props.editModeOn} isDraggable={true} key={item.id} sortData={item.id} data={item} getDataById={this.getDataById} getIndexById={this.getIndexById} removeChild={this.removeChild} _onDestroy={this._onDestroy} />;
  }

  showEditForm() {
    const handleUpdateElement = (element) => this.updateElement(element);
    handleUpdateElement.bind(this);

    const formElementEditProps = {
      showCorrectColumn: this.props.showCorrectColumn,
      files: this.props.files,
      manualEditModeOff: this.manualEditModeOff,
      preview: this,
      element: this.props.editElement,
      updateElement: handleUpdateElement,
    };

    return this.props.renderEditForm(formElementEditProps);
  }

  render() {
    let classes = this.props.className;
    if (this.props.editMode) { classes += ' is-editing'; }
    const data = this.state.data.filter(x => !!x && !x.parentId);
    const byId = new Map(this.state.data.map(item => [item.id, item]));
    const canvas = {
      byId,
      resolve: (drag, target) => resolveDrop(byId, drag, target),
      commit: (drag, target) => {
        const next = applyDrop(this.state.data, drag, target);
        if (!next) return { rejected: true };
        this.seq += 1;
        this.pendingDrop = next.droppedId;
        store.dispatch('updateOrder', next.items);
        return { destination: 'canvas' };
      },
    };
    const items = data.map((item, index) => this.getElement(item, index));
    return (
      <div className={classes}>
        <div className="edit-form" ref={this.editForm}>
          {this.props.editElement !== null && this.showEditForm()}
        </div>
        <CanvasDrop.Provider value={canvas}>
          <div className="Sortable" ref={this.canvasRoot}>{items}</div>
          <PlaceHolder id="form-place-holder" show={items.length === 0} index={items.length} />
        </CanvasDrop.Provider>
        <CustomDragLayer/>
      </div>
    );
  }
}
Preview.defaultProps = {
  showCorrectColumn: false,
  files: [],
  editMode: false,
  editElement: null,
  className: 'col-md-9 react-form-builder-preview float-left',
  renderEditForm: props => <FormElementsEdit {...props} />,
};
