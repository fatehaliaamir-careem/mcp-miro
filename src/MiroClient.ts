import fetch from 'node-fetch';
import puppeteer from 'puppeteer';
import path from 'path';

interface MiroBoard {
  id: string;
  name: string;
  description?: string;
}

interface MiroBoardsResponse {
  data: MiroBoard[];
  total: number;
  size: number;
  offset: number;
}

interface MiroItem {
  id: string;
  type: string;
  [key: string]: any;
}

interface MiroItemsResponse {
  data: MiroItem[];
  cursor?: string;
}

interface MiroExportJob {
  jobId: string;
  jobStatus: 'IN_PROGRESS' | 'FINISHED' | 'FAILED';
  results?: MiroExportResult[];
  error?: string;
}

interface MiroExportResult {
  boardId: string;
  exportLink: string;
  expiresAt: string;
}

export class MiroClient {
  constructor(private token: string) {}

  private async fetchApi(path: string, options: { method?: string; body?: any } = {}) {
    const response = await fetch(`https://api.miro.com/v2${path}`, {
      method: options.method || 'GET',
      headers: {
        'Authorization': `Bearer ${this.token}`,
        'Content-Type': 'application/json'
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {})
    });
    
    if (!response.ok) {
      throw new Error(`Miro API error: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  async getBoards(): Promise<MiroBoard[]> {
    const response = await this.fetchApi('/boards') as MiroBoardsResponse;
    return response.data;
  }

  async getBoardItems(boardId: string): Promise<MiroItem[]> {
    const response = await this.fetchApi(`/boards/${boardId}/items?limit=50`) as MiroItemsResponse;
    return response.data;
  }

  async createStickyNote(boardId: string, data: any): Promise<MiroItem> {
    return this.fetchApi(`/boards/${boardId}/sticky_notes`, {
      method: 'POST',
      body: data
    }) as Promise<MiroItem>;
  }

  async bulkCreateItems(boardId: string, items: any[]): Promise<MiroItem[]> {
    const response = await fetch(`https://api.miro.com/v2/boards/${boardId}/items/bulk`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(items)
    });
    
    if (!response.ok) {
      const error = await response.json() as { message?: string };
      throw new Error(`Miro API error: ${error.message || response.statusText}`);
    }

    const result = await response.json() as { data: MiroItem[] };
    return result.data || [];
  }

  async getFrames(boardId: string): Promise<MiroItem[]> {
    const response = await this.fetchApi(`/boards/${boardId}/items?type=frame&limit=50`) as MiroItemsResponse;
    return response.data;
  }

  async getItemsInFrame(boardId: string, frameId: string): Promise<MiroItem[]> {
    const response = await this.fetchApi(`/boards/${boardId}/items?parent_item_id=${frameId}&limit=50`) as MiroItemsResponse;
    return response.data;
  }

  async createShape(boardId: string, data: any): Promise<MiroItem> {
    return this.fetchApi(`/boards/${boardId}/shapes`, {
      method: 'POST',
      body: data
    }) as Promise<MiroItem>;
  }

  // Board Export API methods (Enterprise feature)
  async createBoardExport(boardIds: string[], requestId?: string): Promise<string> {
    const response = await this.fetchApi('/board_exports', {
      method: 'POST',
      body: {
        boardIds,
        requestId: requestId || this.generateRequestId()
      }
    }) as { jobId: string };
    
    return response.jobId;
  }

  async getBoardExportStatus(jobId: string): Promise<MiroExportJob> {
    return this.fetchApi(`/board_exports/${jobId}`) as Promise<MiroExportJob>;
  }

  async waitForExportCompletion(jobId: string, timeoutMs: number = 300000): Promise<MiroExportResult[]> {
    const startTime = Date.now();
    const pollInterval = 2000; // 2 seconds

    while (Date.now() - startTime < timeoutMs) {
      const status = await this.getBoardExportStatus(jobId);
      
      if (status.jobStatus === 'FINISHED' && status.results) {
        return status.results;
      } else if (status.jobStatus === 'FAILED') {
        throw new Error(`Export failed: ${status.error || 'Unknown error'}`);
      }
      
      // Wait before polling again
      await new Promise(resolve => setTimeout(resolve, pollInterval));
    }
    
    throw new Error('Export timeout: Export did not complete within the specified time');
  }

  async exportBoard(boardId: string): Promise<MiroExportResult> {
    try {
      // Create export job
      const jobId = await this.createBoardExport([boardId]);
      
      // Wait for completion
      const results = await this.waitForExportCompletion(jobId);
      
      if (results.length === 0) {
        throw new Error('No export results received');
      }
      
      return results[0];
    } catch (error) {
      if (error instanceof Error && error.message.includes('404')) {
        throw new Error('Board export is only available for Enterprise accounts. Please upgrade your Miro plan or use alternative export methods.');
      }
      throw error;
    }
  }

  async exportMultipleBoards(boardIds: string[]): Promise<MiroExportResult[]> {
    try {
      // Create export job for multiple boards
      const jobId = await this.createBoardExport(boardIds);
      
      // Wait for completion
      return await this.waitForExportCompletion(jobId);
    } catch (error) {
      if (error instanceof Error && error.message.includes('404')) {
        throw new Error('Board export is only available for Enterprise accounts. Please upgrade your Miro plan or use alternative export methods.');
      }
      throw error;
    }
  }

  async downloadExportFile(exportLink: string): Promise<Buffer> {
    const response = await fetch(exportLink, {
      headers: {
        'Authorization': `Bearer ${this.token}`
      }
    });

    if (!response.ok) {
      throw new Error(`Failed to download export: ${response.status} ${response.statusText}`);
    }

    return Buffer.from(await response.arrayBuffer());
  }

  // Alternative method: Get board images (existing image items)
  async getBoardImages(boardId: string): Promise<MiroItem[]> {
    const response = await this.fetchApi(`/boards/${boardId}/items?type=image&limit=50`) as MiroItemsResponse;
    return response.data;
  }

  async getImageUrl(imageItem: MiroItem, format: 'original' | 'preview' = 'original'): Promise<string> {
    const baseUrl = imageItem.data?.imageUrl;
    if (!baseUrl) {
      throw new Error('Image item does not have a valid imageUrl');
    }
    return `${baseUrl}?format=${format}`;
  }

  // Comprehensive board export with multiple strategies
  async exportBoardAsImage(boardId: string, options: {
    format?: 'png' | 'jpg' | 'pdf';
    quality?: 'low' | 'medium' | 'high';
    fallbackToItems?: boolean;
  } = {}): Promise<{ 
    success: boolean; 
    exportUrl?: string; 
    exportType: 'enterprise_export' | 'item_collection' | 'fallback'; 
    data?: any;
    error?: string;
  }> {
    const { format = 'png', quality = 'high', fallbackToItems = true } = options;

    try {
      // First, try Enterprise Board Export API
      const exportResult = await this.exportBoard(boardId);
      return {
        success: true,
        exportUrl: exportResult.exportLink,
        exportType: 'enterprise_export',
        data: exportResult
      };
    } catch (error) {
      console.log('Enterprise export failed, trying alternative methods...');
      
      if (fallbackToItems) {
        try {
          // Fallback: Get all board items and create a comprehensive data export
          const items = await this.getBoardItems(boardId);
          const images = await this.getBoardImages(boardId);
          
          // Process image URLs
          const processedImages = await Promise.all(
            images.map(async (img) => ({
              ...img,
              fullImageUrl: await this.getImageUrl(img, 'original'),
              previewImageUrl: await this.getImageUrl(img, 'preview')
            }))
          );

          return {
            success: true,
            exportType: 'item_collection',
            data: {
              boardId,
              totalItems: items.length,
              items,
              images: processedImages,
              exportedAt: new Date().toISOString(),
              format: 'json'
            }
          };
        } catch (fallbackError) {
          return {
            success: false,
            exportType: 'fallback',
            error: `All export methods failed. Enterprise API: ${error instanceof Error ? error.message : 'Unknown error'}. Fallback: ${fallbackError instanceof Error ? fallbackError.message : 'Unknown error'}`
          };
        }
      } else {
        return {
          success: false,
          exportType: 'enterprise_export',
          error: error instanceof Error ? error.message : 'Unknown error'
        };
      }
    }
  }

  // Export board as structured data with visual layout information
  async exportBoardAsStructuredData(boardId: string): Promise<{
    success: boolean;
    data?: any;
    error?: string;
  }> {
    try {
      const [items, frames] = await Promise.all([
        this.getBoardItems(boardId),
        this.getFrames(boardId)
      ]);

      // Group items by frames if they exist
      const frameStructure: any = {};
      
      for (const frame of frames) {
        const frameItems = await this.getItemsInFrame(boardId, frame.id);
        frameStructure[frame.id] = {
          frame,
          items: frameItems
        };
      }

      // Get items not in any frame
      const allFrameItemIds = new Set();
      Object.values(frameStructure).forEach((frameData: any) => {
        frameData.items.forEach((item: MiroItem) => allFrameItemIds.add(item.id));
      });
      
      const unframedItems = items.filter(item => !allFrameItemIds.has(item.id));

      return {
        success: true,
        data: {
          boardId,
          exportedAt: new Date().toISOString(),
          totalItems: items.length,
          frames: frameStructure,
          unframedItems,
          summary: {
            frameCount: frames.length,
            totalItems: items.length,
            itemsByType: this.groupItemsByType(items)
          }
        }
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  // Get board content as markdown (for text-based items)
  async exportBoardAsMarkdown(boardId: string): Promise<{
    success: boolean;
    markdown?: string;
    error?: string;
  }> {
    try {
      const [items, frames] = await Promise.all([
        this.getBoardItems(boardId),
        this.getFrames(boardId)
      ]);

      let markdown = `# Board Export\n\nBoard ID: ${boardId}\nExported: ${new Date().toISOString()}\n\n`;

      // Export frames and their content
      for (const frame of frames) {
        markdown += `## Frame: ${frame.data?.title || 'Untitled Frame'}\n\n`;
        
        const frameItems = await this.getItemsInFrame(boardId, frame.id);
        markdown += this.itemsToMarkdown(frameItems);
        markdown += '\n---\n\n';
      }

      // Export unframed items
      const allFrameItemIds = new Set();
      for (const frame of frames) {
        const frameItems = await this.getItemsInFrame(boardId, frame.id);
        frameItems.forEach(item => allFrameItemIds.add(item.id));
      }
      
      const unframedItems = items.filter(item => !allFrameItemIds.has(item.id));
      
      if (unframedItems.length > 0) {
        markdown += `## Unframed Items\n\n`;
        markdown += this.itemsToMarkdown(unframedItems);
      }

      return {
        success: true,
        markdown
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  private groupItemsByType(items: MiroItem[]): Record<string, number> {
    return items.reduce((acc, item) => {
      acc[item.type] = (acc[item.type] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
  }

  private itemsToMarkdown(items: MiroItem[]): string {
    let markdown = '';
    
    items.forEach(item => {
      switch (item.type) {
        case 'sticky_note':
          markdown += `### Sticky Note\n${item.data?.text || '(No text)'}\n\n`;
          break;
        case 'text':
          markdown += `### Text\n${item.data?.text || '(No text)'}\n\n`;
          break;
        case 'shape':
          markdown += `### Shape (${item.data?.shape || 'unknown'})\n${item.data?.text || '(No text)'}\n\n`;
          break;
        case 'connector':
          markdown += `### Connector\n${item.data?.text || '(No text)'}\n\n`;
          break;
        case 'image':
          markdown += `### Image\n![Image](${item.data?.imageUrl || ''})\n\n`;
          break;
        default:
          markdown += `### ${item.type}\n${JSON.stringify(item.data, null, 2)}\n\n`;
      }
    });
    
    return markdown;
  }

  // Check if Enterprise features are available
  async checkEnterpriseFeatures(): Promise<{
    hasEnterpriseExport: boolean;
    error?: string;
  }> {
    try {
      // Try to access the export endpoint with a dummy request to check availability
      await this.fetchApi('/board_exports');
      return { hasEnterpriseExport: true };
    } catch (error) {
      if (error instanceof Error && error.message.includes('404')) {
        return { 
          hasEnterpriseExport: false, 
          error: 'Enterprise Board Export API not available. Upgrade to Enterprise plan for full export capabilities.' 
        };
      }
      return { 
        hasEnterpriseExport: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      };
    }
  }

  private generateRequestId(): string {
    return 'export_' + Math.random().toString(36).substr(2, 9) + '_' + Date.now();
  }

  // Export board as HTML with visual representation
  async exportBoardAsHTML(boardId: string): Promise<{
    success: boolean;
    html?: string;
    error?: string;
  }> {
    try {
      const [items, frames] = await Promise.all([
        this.getBoardItems(boardId),
        this.getFrames(boardId)
      ]);

      // Calculate board bounds for proper scaling
      const bounds = this.calculateBoardBounds(items);
      const scaleFactor = 0.5; // Scale down for better viewing

      let html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Miro Board Export - ${boardId}</title>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            margin: 0;
            padding: 20px;
            background: #f8f9fa;
        }
        .board-container {
            background: white;
            border-radius: 8px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.1);
            padding: 20px;
            margin: 0 auto;
            position: relative;
            overflow: hidden;
        }
        .board-canvas {
            position: relative;
            width: ${bounds.width * scaleFactor}px;
            height: ${bounds.height * scaleFactor}px;
            margin: 0 auto;
            border: 1px solid #e1e5e9;
            border-radius: 4px;
            background: #ffffff;
        }
        .board-item {
            position: absolute;
            border-radius: 4px;
            display: flex;
            align-items: center;
            justify-content: center;
            text-align: center;
            font-size: 12px;
            font-weight: 500;
            padding: 8px;
            box-sizing: border-box;
            word-wrap: break-word;
            overflow: hidden;
        }
        .sticky-note {
            box-shadow: 0 2px 4px rgba(0,0,0,0.1);
            border: 1px solid rgba(0,0,0,0.1);
        }
        .shape {
            border: 2px solid;
            font-weight: 600;
        }
        .frame {
            border: 2px dashed #666;
            background: rgba(0,0,0,0.02);
            font-weight: 700;
            font-size: 14px;
        }
        .board-header {
            text-align: center;
            margin-bottom: 20px;
        }
        .board-title {
            font-size: 24px;
            font-weight: 700;
            color: #333;
            margin-bottom: 8px;
        }
        .board-meta {
            color: #666;
            font-size: 14px;
        }
        .legend {
            margin-top: 20px;
            padding: 15px;
            background: #f8f9fa;
            border-radius: 6px;
            border-left: 4px solid #007acc;
        }
        .legend h3 {
            margin: 0 0 10px 0;
            color: #333;
            font-size: 16px;
        }
        .legend-item {
            display: inline-block;
            margin: 5px 10px 5px 0;
            padding: 4px 8px;
            border-radius: 4px;
            font-size: 12px;
            font-weight: 500;
        }
        .export-info {
            margin-top: 20px;
            padding: 10px;
            background: #e8f4fd;
            border-radius: 4px;
            font-size: 12px;
            color: #0366d6;
        }
    </style>
</head>
<body>
    <div class="board-container">
        <div class="board-header">
            <div class="board-title">Miro Board Export</div>
            <div class="board-meta">
                Board ID: ${boardId} | 
                Exported: ${new Date().toLocaleString()} | 
                Items: ${items.length}
            </div>
        </div>
        
        <div class="board-canvas">`;

      // Render frames first (as background)
      for (const frame of frames) {
        const pos = this.normalizePosition(frame.position, bounds, scaleFactor);
        const size = this.normalizeSize(frame.geometry, scaleFactor);
        
        html += `
            <div class="board-item frame" style="
                left: ${pos.x}px;
                top: ${pos.y}px;
                width: ${size.width}px;
                height: ${size.height}px;
                z-index: 1;
            ">
                ${this.escapeHtml(frame.data?.title || 'Frame')}
            </div>`;
      }

      // Render all other items
      for (const item of items) {
        if (item.type === 'frame') continue; // Already rendered

        const pos = this.normalizePosition(item.position, bounds, scaleFactor);
        const size = this.normalizeSize(item.geometry, scaleFactor);
        const style = this.getItemHTMLStyle(item, scaleFactor);
        
        html += `
            <div class="board-item ${item.type}" style="
                left: ${pos.x}px;
                top: ${pos.y}px;
                width: ${size.width}px;
                height: ${size.height}px;
                ${style}
                z-index: 10;
            ">
                ${this.getItemContent(item)}
            </div>`;
      }

      html += `
        </div>
        
        <div class="legend">
            <h3>Board Legend</h3>
            ${this.generateLegend(items)}
        </div>
        
        <div class="export-info">
            <strong>Export Info:</strong> This board was exported from Miro using the MCP Miro Node client. 
            Original board contains ${items.length} items. 
            Layout is approximate and scaled for display.
        </div>
    </div>
</body>
</html>`;

      return {
        success: true,
        html
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  // Convert HTML to image using Puppeteer
  async convertHTMLToImage(html: string, options: {
    format?: 'png' | 'jpeg' | 'webp';
    quality?: number;
    width?: number;
    height?: number;
    fullPage?: boolean;
    outputPath?: string;
  } = {}): Promise<{
    success: boolean;
    imagePath?: string;
    imageBuffer?: Buffer;
    error?: string;
  }> {
    const {
      format = 'png',
      quality = 90,
      width = 1200,
      height = 800,
      fullPage = true,
      outputPath
    } = options;

    let browser;
    
    try {
      // Launch browser
      browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
      });

      const page = await browser.newPage();
      
      // Set viewport
      await page.setViewport({ width, height });
      
      // Set content
      await page.setContent(html, {
        waitUntil: 'networkidle0'
      });

      // Take screenshot
      const screenshotOptions: any = {
        type: format,
        fullPage,
        ...(format !== 'png' && { quality })
      };

      if (outputPath) {
        screenshotOptions.path = outputPath;
      }

      const imageBuffer = await page.screenshot(screenshotOptions);
      const buffer = Buffer.isBuffer(imageBuffer) ? imageBuffer : Buffer.from(imageBuffer as string, 'base64');

      await browser.close();

      return {
        success: true,
        imagePath: outputPath,
        imageBuffer: buffer,
      };

    } catch (error) {
      if (browser) {
        await browser.close();
      }
      
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred during HTML to image conversion'
      };
    }
  }

  // Enhanced export board as image with HTML rendering
  async exportBoardAsImageFile(boardId: string, options: {
    format?: 'png' | 'jpeg' | 'webp';
    quality?: number;
    width?: number;
    height?: number;
    outputDir?: string;
    returnBase64?: boolean;
  } = {}): Promise<{
    success: boolean;
    imagePath?: string;
    imageBase64?: string;
    error?: string;
  }> {
    const {
      format = 'png',
      quality = 90,
      width = 1200,
      height = 800,
      outputDir = process.cwd(),
      returnBase64 = false
    } = options;

    try {
      // First get the HTML representation
      const htmlResult = await this.exportBoardAsHTML(boardId);
      
      if (!htmlResult.success || !htmlResult.html) {
        return {
          success: false,
          error: `Failed to generate HTML: ${htmlResult.error}`
        };
      }

      // Generate output path
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `miro-board-${boardId}-${timestamp}.${format}`;
      const outputPath = path.join(outputDir, filename);

      // Convert HTML to image
      const imageResult = await this.convertHTMLToImage(htmlResult.html, {
        format,
        quality,
        width,
        height,
        fullPage: true,
        outputPath
      });

      if (!imageResult.success) {
        return {
          success: false,
          error: `Failed to convert HTML to image: ${imageResult.error}`
        };
      }

      const result: any = {
        success: true,
        imagePath: outputPath
      };

      // Add base64 encoding if requested
      if (returnBase64 && imageResult.imageBuffer) {
        result.imageBase64 = imageResult.imageBuffer.toString('base64');
      }

      return result;

    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred during board export'
      };
    }
  }

  private calculateBoardBounds(items: MiroItem[]): { x: number; y: number; width: number; height: number } {
    if (items.length === 0) {
      return { x: 0, y: 0, width: 800, height: 600 };
    }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

    items.forEach(item => {
      if (item.position && item.geometry) {
        const x = item.position.x || 0;
        const y = item.position.y || 0;
        const width = item.geometry.width || 200;
        const height = item.geometry.height || 200;

        minX = Math.min(minX, x - width / 2);
        minY = Math.min(minY, y - height / 2);
        maxX = Math.max(maxX, x + width / 2);
        maxY = Math.max(maxY, y + height / 2);
      }
    });

    // Add some padding
    const padding = 100;
    return {
      x: minX - padding,
      y: minY - padding,
      width: (maxX - minX) + (padding * 2),
      height: (maxY - minY) + (padding * 2)
    };
  }

  private normalizePosition(position: any, bounds: any, scaleFactor: number): { x: number; y: number } {
    const x = ((position?.x || 0) - bounds.x) * scaleFactor;
    const y = ((position?.y || 0) - bounds.y) * scaleFactor;
    return { x, y };
  }

  private normalizeSize(geometry: any, scaleFactor: number): { width: number; height: number } {
    return {
      width: (geometry?.width || 200) * scaleFactor,
      height: (geometry?.height || 200) * scaleFactor
    };
  }

  private getItemHTMLStyle(item: MiroItem, scaleFactor: number): string {
    const style = item.style || {};
    let css = '';

    // Background color
    if (style.fillColor) {
      css += `background-color: ${this.convertMiroColor(style.fillColor)};`;
    }

    // Border
    if (style.borderColor) {
      css += `border-color: ${style.borderColor};`;
    }
    if (style.borderWidth) {
      css += `border-width: ${Math.max(1, (style.borderWidth * scaleFactor))}px;`;
    }

    // Text styling
    if (style.color) {
      css += `color: ${style.color};`;
    }
    if (style.fontSize) {
      css += `font-size: ${Math.max(10, style.fontSize * scaleFactor)}px;`;
    }

    // Text alignment
    if (style.textAlign) {
      css += `text-align: ${style.textAlign};`;
    }

    return css;
  }

  private convertMiroColor(color: string): string {
    const colorMap: Record<string, string> = {
      'yellow': '#FEF445',
      'light_yellow': '#FFF9B1',
      'orange': '#F5A623',
      'light_green': '#D5F692',
      'green': '#8FD14F',
      'dark_green': '#0CA789',
      'cyan': '#12CDD4',
      'light_blue': '#9FD4F8',
      'blue': '#337AFF',
      'dark_blue': '#1259FF',
      'violet': '#9B51E0',
      'pink': '#EA94BB',
      'light_pink': '#F2A5C5',
      'red': '#F24726',
      'gray': '#CFD4DB',
      'black': '#2D3748'
    };

    return colorMap[color] || color;
  }

  private getItemContent(item: MiroItem): string {
    let content = '';
    
    if (item.data?.content) {
      content = item.data.content;
    } else if (item.data?.text) {
      content = item.data.text;
    } else if (item.type === 'shape' && item.data?.shape) {
      content = item.data.shape.replace(/_/g, ' ').replace(/flow chart/, 'flowchart');
    } else {
      content = item.type;
    }

    return this.escapeHtml(content);
  }

  private generateLegend(items: MiroItem[]): string {
    const typeCount = this.groupItemsByType(items);
    let legend = '';

    Object.entries(typeCount).forEach(([type, count]) => {
      const color = this.getTypeColor(type);
      legend += `<span class="legend-item" style="background: ${color}; color: ${this.getContrastColor(color)}">
        ${type}: ${count}
      </span>`;
    });

    return legend;
  }

  private getTypeColor(type: string): string {
    const colors: Record<string, string> = {
      'sticky_note': '#FEF445',
      'shape': '#9FD4F8',
      'text': '#CFD4DB',
      'frame': '#F5F5F5',
      'image': '#F2A5C5',
      'connector': '#8FD14F'
    };
    return colors[type] || '#E2E8F0';
  }

  private getContrastColor(hexColor: string): string {
    // Simple contrast calculation
    if (hexColor.includes('#FEF445') || hexColor.includes('#F5F5F5') || hexColor.includes('#CFD4DB')) {
      return '#000000';
    }
    return '#FFFFFF';
  }

  private escapeHtml(text: string): string {
    const div = { innerHTML: '' } as any;
    div.textContent = text;
    return div.innerHTML || text.replace(/[&<>"']/g, (m: string) => {
      const escapeMap: Record<string, string> = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      };
      return escapeMap[m];
    });
  }
}