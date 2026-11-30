// precept.controller.ts
import { Controller, Get } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { RandomContentService } from "./precept.service";

@ApiTags("Bibles")
@Controller("random-content")
export class RandomContentController {
  constructor(private readonly service: RandomContentService) {}

  @ApiOperation({
    summary: "Precept of the Day",
    description:
      "One KJV verse per (UTC) day, the same for every user. Response: bookId, bookName, chapterNumber, verseNumber, content, date.",
  })
  @Get()
  async getRandomVerse() {
    return this.service.getPreceptOfTheDay();
  }
}
