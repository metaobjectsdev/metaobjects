import { CommonModule } from "@angular/common";
import { Component, EventEmitter, Inject, Input, Optional, Output } from "@angular/core";
import type { ScreensConfig, UiBreadcrumbItem, UiMenuItem } from "@metaobjectsdev/runtime-web";
import { ScreensToken } from "./screens.js";

/** Menu item with an optional model permission checked against `screens.can`. */
export interface AngularMenuItem extends UiMenuItem {
  readonly permission?: string | undefined;
  readonly children?: readonly AngularMenuItem[] | undefined;
}

/** Filter a menu tree by `can(permission)`, dropping disallowed items and empty sections. */
export function filterMenuItems(
  items: readonly AngularMenuItem[],
  can?: ((permission: string) => boolean) | undefined,
): AngularMenuItem[] {
  const out: AngularMenuItem[] = [];
  for (const item of items) {
    if (item.permission !== undefined && can !== undefined && !can(item.permission)) continue;
    if (item.children !== undefined && item.children.length > 0) {
      const visibleChildren = filterMenuItems(item.children, can);
      if (visibleChildren.length === 0 && item.href === undefined) continue;
      out.push({ ...item, children: visibleChildren });
    } else {
      out.push(item);
    }
  }
  return out;
}

/**
 * Angular frame and navigation menu shell (`<mo-frame>`), matching UI catalog v1 `Frame`.
 * Filters menu entries via `screens.can` (or an explicit `[can]` input) and delegates
 * link clicks to `screens.open` (or `(navigate)`).
 */
@Component({
  selector: "mo-frame",
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="metaobjects-frame">
      <header class="metaobjects-frame-header" *ngIf="title">
        <span class="metaobjects-frame-title">{{ title }}</span>
      </header>
      <nav class="metaobjects-menu" aria-label="Navigation">
        <ul class="metaobjects-menu-list">
          <li *ngFor="let item of visibleMenu()" [class]="item.children?.length ? 'metaobjects-menu-section' : 'metaobjects-menu-item'">
            <a *ngIf="!item.children?.length || item.href !== undefined"
               class="metaobjects-menu-link"
               [attr.href]="item.href ?? '#'"
               [attr.aria-current]="isActive(item) ? 'page' : null"
               (click)="onLinkClick($event, item.place)">{{ item.label }}</a>
            <span *ngIf="item.children?.length && item.href === undefined"
                  class="metaobjects-menu-section-label">{{ item.label }}</span>
            <ul *ngIf="item.children?.length" class="metaobjects-menu-list">
              <li *ngFor="let child of item.children" class="metaobjects-menu-item">
                <a class="metaobjects-menu-link"
                   [attr.href]="child.href ?? '#'"
                   [attr.aria-current]="isActive(child) ? 'page' : null"
                   (click)="onLinkClick($event, child.place)">{{ child.label }}</a>
              </li>
            </ul>
          </li>
        </ul>
      </nav>
      <main class="metaobjects-frame-main">
        <button *ngIf="showBack" type="button" class="metaobjects-frame-back" (click)="back.emit()">Back</button>
        <nav *ngIf="breadcrumbs?.length" class="metaobjects-breadcrumbs" aria-label="Breadcrumb">
          <ol class="metaobjects-breadcrumb-list">
            <li *ngFor="let crumb of breadcrumbs" class="metaobjects-breadcrumb-item">{{ crumb.label }}</li>
          </ol>
        </nav>
        <ng-content></ng-content>
      </main>
    </div>
  `,
})
export class FrameComponent {
  @Input() title?: string;
  @Input() menu: readonly AngularMenuItem[] = [];
  @Input() currentPlace?: string;
  @Input() breadcrumbs?: readonly UiBreadcrumbItem[];
  @Input() showBack = false;
  @Input() can?: (permission: string) => boolean;
  @Output() navigate = new EventEmitter<string>();
  @Output() back = new EventEmitter<void>();

  constructor(@Optional() @Inject(ScreensToken) private readonly screens: ScreensConfig<any> | null) {}

  visibleMenu(): AngularMenuItem[] {
    return filterMenuItems(this.menu, this.can ?? this.screens?.can);
  }

  isActive(item: AngularMenuItem): boolean {
    return item.active ?? (this.currentPlace !== undefined && item.place === this.currentPlace);
  }

  onLinkClick(event: MouseEvent, place: string): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    this.navigate.emit(place);
    this.screens?.open?.(place);
  }
}
